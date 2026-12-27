// v2.9.246: the Movie Wheel (Movie Night all year; Christmas until Christmas). The wheel and its title fill the screen; the choices and the
// Christmas picks open in a sheet from the corner buttons. A spin ends in a splash of tonight's movie, then the movie's screen from Movies
// (Watch, Trailer, Cast…); Back returns to the wheel.
// Before: the Christmas Movie Wheel. Opened from Media (on unless Settings > Media switches it off). Full screen: falling snow, a wheel of
// the classics from the Plex "Christmas Hits" library ringed with blinking bulbs, a candy-cane pointer that flicks on every slice, and a
// countdown to Christmas. Spin: the server picks the day's movie (the same one on every tablet), the wheel winds down onto it with ticks,
// then confetti and a chime, and the movie's card: Watch (pick the room, played there through Luma, from where it was left) or Spin again.
// A movie picked on an earlier day comes off the wheel; the days so far are the row of posters under the countdown.
// Only transform and opacity animate (Fire HD 10); the wheel is one SVG group turned by requestAnimationFrame.
import { esc } from './util.js';
import { store, subscribe } from './store.js';

const API = '/api/xmas-wheel';
const okImg = (p) => (typeof p === 'string' && p.startsWith('/api/luma/img/plex?') ? p : '');
const withW = (p, w) => { const u = okImg(p); return u ? (/[?&]w=/.test(u) ? u.replace(/([?&]w=)\d+/, `$1${w}`) : `${u}&w=${w}`) : ''; };
const pad = (n) => String(n).padStart(2, '0');
export const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (day) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || ''); return m ? `${MONTHS[+m[2] - 1]} ${+m[3]}` : ''; };
// the wheel's short name for a movie
const NICK = { 'rudolph the red nosed reindeer': 'Rudolph', 'how the grinch stole christmas': 'The Grinch', 'how the grinch stole christmas!': 'The Grinch', 'the muppet christmas carol': 'Muppet Christmas Carol' };
const short = (t) => NICK[String(t || '').toLowerCase().replace(/-/g, ' ')] || String(t || '').replace(/^(National Lampoon's|Dr\. Seuss'|Disney's)\s+/i, '').replace(/:\s.*$/, '').replace(/\s+\(\d{4}\)$/, '');

const I = {
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  play: '<path d="M7 4.8v14.4a.8.8 0 0 0 1.2.7l11.3-7.2a.8.8 0 0 0 0-1.4L8.2 4.1A.8.8 0 0 0 7 4.8z" fill="currentColor" stroke="none"/>',
  again: '<path d="M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5"/>',
  back: '<path d="M15 6l-6 6 6 6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  tv: '<rect x="3" y="5" width="18" height="12.5" rx="2"/><path d="M8.5 21h7M12 17.5V21"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  tree: '<path d="M12 2.5 6.5 10h3L5 16h5.5v4.5h3V16H19l-4.5-6h3z"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  shuffle: '<path d="M3 7h3.5c2 0 3.3 1 4.5 2.8l2 3.4c1.2 1.8 2.5 2.8 4.5 2.8H21M3 17h3.5c1.4 0 2.5-.5 3.4-1.4M14.1 8.4C15 7.5 16.1 7 17.5 7H21M18 4l3 3-3 3M18 14l3 3-3 3"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  star: '<path d="M12 2.8l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 16.8l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" fill="currentColor" stroke="none"/>',
};
// a little Rotten Tomatoes tomato (the emoji is missing on the tablet's fonts)
const TOMATO = '<svg class="xw-tom" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="14" r="8.2" fill="#FA320A"/><path d="M12 6.2c-1.2-1.9-3.4-2.3-4.8-1.6 1.3.2 2.4 1 3 2-1.6-.4-3.4.2-4.2 1.4 1.7-.3 3.5.1 4.6 1 .5-.9 1-1.9 1.4-2.8zm0 0c1.2-1.9 3.4-2.3 4.8-1.6-1.3.2-2.4 1-3 2 1.6-.4 3.4.2 4.2 1.4-1.7-.3-3.5.1-4.6 1-.5-.9-1-1.9-1.4-2.8z" fill="#00912D"/></svg>';
const ic = (n, cls = '') => `<svg class="xw-ic${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[n]}</svg>`;

async function getJ(u) { const r = await fetch(u, { credentials: 'same-origin', cache: 'no-store' }); if (!r.ok) throw new Error(String(r.status)); return r.json(); }
async function postJ(u, body) {
  const r = await fetch(u, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return r.json().catch(() => ({}));
}

// ---------- sound (Web Audio, made on the first tap; quiet) ----------
let AC = null;
function ac() {
  try { if (!AC) AC = new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); } catch { AC = null; }
  return AC;
}
function tick() {
  const a = ac(); if (!a) return;
  const o = a.createOscillator(); const g = a.createGain();
  o.type = 'square'; o.frequency.value = 1700;
  g.gain.setValueAtTime(0.035, a.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.03);
  o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + 0.035);
}
function chime() {
  const a = ac(); if (!a) return;
  // a little sleigh-bell flourish: up the major chord, then a sparkle
  [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568].forEach((f, i) => {
    const t = a.currentTime + i * 0.085;
    const o = a.createOscillator(); const g = a.createGain();
    o.type = 'triangle'; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.09, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    o.connect(g).connect(a.destination); o.start(t); o.stop(t + 1);
  });
}

// ---------- the wheel ----------
const R = 228; // slice radius in the 520-unit SVG
const pt = (deg, r) => { const a = (deg * Math.PI) / 180; return [+(r * Math.sin(a)).toFixed(2), +(-r * Math.cos(a)).toFixed(2)]; };
const COLORS = ['red', 'green'];
function wheelSvg(slices) {
  const n = Math.max(1, slices.length);
  const seg = 360 / n;
  const pr = Math.max(11, Math.min(24, 200 * Math.sin((Math.PI / n)) * 0.62)); // poster badge radius
  // the title runs from just outside the hub to just inside the poster badge; a long one goes on two lines
  const x1 = R - pr * 2 - 14; const room = x1 - 66; const lineMax = Math.max(9, 2 * R * Math.sin(Math.PI / n) * 0.5);
  const label = (t) => {
    let lines = [t];
    if (t.length > 13 && t.includes(' ')) {
      const w = t.split(' '); let best = null;
      for (let k = 1; k < w.length; k++) { const a = w.slice(0, k).join(' '); const b = w.slice(k).join(' '); const sc = Math.max(a.length, b.length); if (!best || sc < best.sc) best = { sc, l: [a, b] }; }
      lines = best.l;
    }
    const long = Math.max(...lines.map((l) => l.length));
    const f = Math.max(9, Math.min(lines.length > 1 ? Math.min(15, lineMax / 2.1) : Math.min(19, lineMax), room / (long * 0.56)));
    const tsp = lines.length > 1 ? lines.map((l, j) => `<tspan x="${x1.toFixed(1)}" dy="${j ? '1.08em' : '-0.2em'}">${esc(l)}</tspan>`).join('') : esc(t);
    return { f, tsp };
  };
  const parts = slices.map((m, i) => {
    const a0 = i * seg - seg / 2; const a1 = a0 + seg;
    const [ax, ay] = pt(a0, R); const [bx, by] = pt(a1, R);
    const col = n % 2 && i === n - 1 ? 'gold' : COLORS[i % 2];
    const t = short(m.title);
    const p = withW(m.poster, 150);
    const path = n === 1 ? `<circle r="${R}" class="xw-sl ${col}"/>` : `<path class="xw-sl ${col}" d="M0 0L${ax} ${ay}A${R} ${R} 0 0 1 ${bx} ${by}Z"/>`;
    return `<g data-sl="${esc(m.rk)}">${path}
      <g transform="rotate(${(i * seg - 90).toFixed(3)})">
        ${(() => { const L = label(t); return `<text class="xw-st ${col}" x="${x1.toFixed(1)}" y="0" dy="0.35em" text-anchor="end" style="font-size:${L.f.toFixed(1)}px">${L.tsp}</text>`; })()}
        ${p ? `<g transform="translate(${(R - pr - 7).toFixed(1)} 0) rotate(90)"><circle r="${(pr + 2).toFixed(1)}" class="xw-pring"/><image href="${esc(p)}" x="${-pr}" y="${-pr * 1.5}" width="${pr * 2}" height="${pr * 3}" preserveAspectRatio="xMidYMid slice" clip-path="url(#xw-clip)"/></g>` : ''}
      </g></g>`;
  }).join('');
  const bulbs = Array.from({ length: 30 }, (_, i) => { const [x, y] = pt(i * 12, R + 15); return `<circle class="xw-bulb ${i % 2 ? 'b' : 'a'}" cx="${x}" cy="${y}" r="5.2"/>`; }).join('');
  return `<svg class="xw-wheel" viewBox="-260 -260 520 520" aria-hidden="true">
    <defs>
      <clipPath id="xw-clip"><circle r="${pr.toFixed(1)}"/></clipPath>
      <radialGradient id="xw-hub" cx="40%" cy="35%" r="70%"><stop offset="0" stop-color="#FFF4C7"/><stop offset="0.45" stop-color="#E9BE57"/><stop offset="1" stop-color="#9C6C1C"/></radialGradient>
      <radialGradient id="xw-sheen" cx="50%" cy="50%" r="50%"><stop offset="0.55" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.32"/></radialGradient>
    </defs>
    <circle r="${R + 26}" class="xw-rim"/>
    <circle r="${R + 4}" class="xw-rim2"/>
    ${bulbs}
    <g class="xw-rot" data-rot>${parts}<circle r="${R}" fill="url(#xw-sheen)" pointer-events="none"/></g>
    <circle r="${R}" class="xw-edge"/>
  </svg>`;
}

// ---------- state ----------
let W = null; // { el, data, slices, rot, spinning, rooms, pick, sending }

function slicesOf(d) { return (d.movies || []).filter((m) => (m.out != null ? !m.out : (!m.picked || m.picked === d.day))); }
function countdown(d) {
  const n = d.daysLeft;
  if (n == null) return '';
  if (n === 0) return '<b class="xw-big">Merry Christmas!</b><span class="xw-cd-sub">It\'s Christmas Day</span>';
  if (n < 0) return '<b class="xw-big sm">Merry Christmas!</b><span class="xw-cd-sub">Spin one more for the holidays</span>';
  if (n === 1) return '<b class="xw-num">1</b><span class="xw-cd-sub">sleep until Christmas<br><em>It\'s Christmas Eve!</em></span>';
  // the days are the big title over the wheel; here, the movies still in play
  const k = slicesOf(d).length;
  return `<b class="xw-num">${k}</b><span class="xw-cd-sub">${k === 1 ? 'movie' : 'movies'} left<br>on the wheel</span>`;
}
// the big title over the wheel
function daysTitle(d) {
  const n = d.daysLeft;
  if (n == null || n < 0) return 'Merry Christmas!';
  if (n === 0) return 'Merry Christmas!';
  if (n === 1) return 'Christmas Eve!';
  return `<b>${n}</b> Days of Christmas`;
}
function historyHtml(d) {
  const past = (d.picks || []).filter((p) => p.day !== d.day);
  if (!past.length) return '<p class="xw-hint">One spin a night until Christmas. Movies we watch come off the wheel, and each day the lowest on Rotten Tomatoes drops out.</p>';
  const by = new Map((d.movies || []).map((m) => [m.rk, m]));
  return `<div class="xw-hist"><span class="xw-hist-h">Our Christmas movies so far</span><div class="xw-hist-row">${past.slice(-6).map((p) => {
    const m = by.get(p.rk) || {};
    const src = withW(m.poster, 150);
    return `<span class="xw-hp" title="${esc(p.title)}">${src ? `<img src="${esc(src)}" alt="" draggable="false">` : `<i>${esc(short(p.title))}</i>`}<em>${esc(dayLabel(p.day))}</em></span>`;
  }).join('')}</div></div>`;
}
// the movies off the wheel today, and why: watched this season, or the lowest on Rotten Tomatoes
function offHtml(d) {
  const w = (d.movies || []).filter((m) => m.out === 'watched');
  const r = (d.movies || []).filter((m) => m.out === 'rt').sort((a, b) => (a.rt == null ? 50 : a.rt) - (b.rt == null ? 50 : b.rt));
  if (!w.length && !r.length) return '';
  const chip = (m, sub, tom = false) => `<span class="xw-off-c"><b>${esc(short(m.title))}</b>${sub ? `<i>${tom ? TOMATO : ''}${esc(sub)}</i>` : ''}</span>`;
  return `<div class="xw-off"><span class="xw-hist-h">Off the wheel</span><div class="xw-off-row">${w.map((m) => chip(m, 'Watched')).join('')}${r.map((m) => chip(m, m.rt != null ? `${m.rt}%` : 'Not rated', m.rt != null)).join('')}</div></div>`;
}
// Christmas: the sheet behind "Our picks" (the countdown, the movies so far, and what came off the wheel)
function introHtml(d) {
  return `<div class="xw-intro">
    <span class="xw-kick">${ic('star')}Christmas Movie Wheel${ic('star')}</span>
    <div class="xw-cd">${countdown(d)}</div>
    ${historyHtml(d)}
    ${offHtml(d)}
    ${slicesOf(d).length ? '' : `<p class="xw-hint">${d.found ? 'Every movie on the wheel has been picked. Merry Christmas!' : `No movies found in the Plex library “${esc(d.library || 'Christmas Hits')}”.`}</p>`}
  </div>`;
}
// the corners: how many movies are on the wheel and tonight's movie (left); Shuffle and the choices, or the Christmas picks (right)
function dockLeftHtml() {
  const d = W.data; const n = W.slices.length;
  let count;
  if (W.mode === 'night') { const deal = W.night.deal || { total: 0 }; count = n ? `<b>${n}</b> of ${deal.total.toLocaleString()} movies` : 'No movies match'; }
  else count = n ? `<b>${n}</b> ${n === 1 ? 'movie' : 'movies'} left on the wheel` : 'The wheel is empty';
  const t = d.today;
  const tp = t ? withW(t.poster || ((d.movies || []).find((m) => m.rk === t.rk) || {}).poster, 150) : '';
  const tonight = t ? `<button type="button" class="xw-tonight" data-xw-open>${tp ? `<img src="${esc(tp)}" alt="" draggable="false">` : ''}<span><small>Tonight's movie</small><b>${esc(t.title || '')}</b></span>${ic('chev')}</button>` : '';
  return `${tonight}<span class="xw-pill">${count}</span>`;
}
function dockRightHtml() {
  if (W.mode === 'night') {
    return `${modesHtml()}<div class="xw-drow"><button type="button" class="xw-dbtn" data-xw-shuffle ${W.night.deal && W.night.deal.total ? '' : 'disabled'}>${ic('shuffle')}<span>Shuffle</span></button>
      <button type="button" class="xw-dbtn pri" data-xw-sheet="night">${ic('sliders')}<span>Choose movies</span></button></div>`;
  }
  return `${modesHtml()}<button type="button" class="xw-dbtn pri" data-xw-sheet="xmas">${ic('star')}<span>Our picks</span></button>`;
}
function paintDocks() {
  const l = W.el.querySelector('[data-xw-dockl]'); const r = W.el.querySelector('[data-xw-dockr]');
  if (l) l.innerHTML = dockLeftHtml();
  if (r) r.innerHTML = dockRightHtml();
}

function snowHtml() {
  return Array.from({ length: 26 }, (_, i) => {
    const x = (i * 37.3) % 100; const s = 4 + ((i * 7) % 9); const d = 9 + ((i * 13) % 12); const dl = -((i * 29) % 20);
    return `<i class="xw-flake" style="left:${x.toFixed(1)}%;width:${s}px;height:${s}px;animation-duration:${d}s;animation-delay:${dl}s;opacity:${(0.35 + ((i * 11) % 6) / 10).toFixed(2)}"></i>`;
  }).join('');
}

// v2.9.246: the Movie Wheel's two modes: Movie Night (all year, the family builds the wheel) and Christmas (a spin a day until Christmas).
// The look follows Settings: auto (Christmas mode looks like Christmas, Movie Night like a cinema), or always one of them.
const wcfg = () => (store.settings && store.settings.xmasWheel) || {};
const xmasOffered = () => wcfg().xmasMode !== false;
const wheelSig = () => {
  const c = wcfg();
  const hid = (store.settings && store.settings.media && store.settings.media.hiddenLibs) || [];
  return JSON.stringify({ xm: c.xmasMode !== false, look: c.look || 'auto', hid });
};
function lookFor(mode) { const l = wcfg().look || 'auto'; return l === 'auto' ? (mode === 'xmas' ? 'christmas' : 'cinema') : l; }
function modesHtml() {
  if (!xmasOffered()) return '';
  const b = (m, label, icon) => `<button type="button" class="${W.mode === m ? 'on' : ''}" data-xw-mode="${m}" aria-pressed="${W.mode === m}">${icon}<span>${label}</span></button>`;
  return `<div class="xw-modes" role="group" aria-label="Wheel">${b('night', 'Movie Night', ic('film'))}${b('xmas', 'Christmas', ic('tree'))}</div>`;
}
function paint() {
  const d = W.data;
  W.slices = slicesOf(d);
  W.el.classList.toggle('cinema', lookFor(W.mode) === 'cinema');
  W.el.classList.toggle('has-modes', xmasOffered());
  W.el.classList.toggle('night', W.mode === 'night');
  const keep = W.el.querySelector('.xw-movie');
  W.el.innerHTML = `<div class="xw-bg"></div><div class="xw-snow" aria-hidden="true">${snowHtml()}</div>
    <div class="xw-lights" aria-hidden="true">${Array.from({ length: 22 }, (_, i) => `<i class="c${i % 4}"></i>`).join('')}</div>
    <div class="xw-full">
      <h1 class="xw-days">${W.mode === 'night' ? 'Movie Night' : daysTitle(d)}</h1>
      <div class="xw-wheelbox" data-xw-wheel>${wheelSvg(W.slices)}
        <svg class="xw-pointer" viewBox="0 0 60 80" aria-hidden="true" data-xw-ptr><defs><linearGradient id="xw-cane" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#E9E3D6"/></linearGradient></defs>
          <path d="M30 76 L8 22 A24 24 0 1 1 52 22 Z" fill="#C8202C" stroke="#F6D27A" stroke-width="3.5" stroke-linejoin="round"/>
          <circle cx="30" cy="25" r="10" fill="url(#xw-cane)" stroke="#F6D27A" stroke-width="2.5"/></svg>
        <button type="button" class="xw-hub" data-xw-spin aria-label="Spin the wheel" ${W.slices.length ? '' : 'disabled'}><svg viewBox="-60 -60 120 120" aria-hidden="true"><circle r="56" fill="url(#xw-hub)" stroke="#FFF1C4" stroke-width="3"/><circle r="45" fill="none" stroke="#7C5212" stroke-opacity="0.35" stroke-width="2"/></svg><span>SPIN</span></button>
      </div>
    </div>
    <button type="button" class="xw-round xw-close" data-xw-close aria-label="Close">${ic('x')}</button>
    <div class="xw-dock l" data-xw-dockl></div>
    <div class="xw-dock r" data-xw-dockr></div>
    <div class="xw-sheet-wrap" data-xw-sheetwrap><div class="xw-sheet" role="dialog" aria-label="Wheel choices"><button type="button" class="xw-round sm xw-sheet-x" data-xw-sheetx aria-label="Close">${ic('x')}</button><div class="xw-sheet-in" data-xw-side></div></div></div>
    <div class="xw-splash" data-xw-splash aria-live="polite"></div>
    <canvas class="xw-confetti" data-xw-confetti></canvas>`;
  if (keep) W.el.appendChild(keep);
  setRot(W.rot, true);
  if (d.today) restOn(d.today.rk);
  paintDocks();
}
// only the wheel and the corners again (a new deal), the sheet stays as it is
function repaintWheel() {
  W.slices = slicesOf(W.data);
  const box = W.el.querySelector('[data-xw-wheel]'); if (!box) return paint();
  const old = box.querySelector('.xw-wheel');
  old.insertAdjacentHTML('afterend', wheelSvg(W.slices)); old.remove();
  box.querySelector('.xw-wheel').classList.add('dealt');
  box.querySelector('[data-xw-spin]').disabled = !W.slices.length;
  setRot(W.rot);
  paintDocks();
}
// the sheet: the Movie Night choices or the Christmas picks
function openSheet(kind) {
  const wrap = W.el.querySelector('[data-xw-sheetwrap]'); if (!wrap) return;
  wrap.querySelector('[data-xw-side]').innerHTML = kind === 'night' ? nightHtml() : introHtml(W.data);
  wrap.dataset.kind = kind;
  wrap.classList.add('open');
}
function closeSheet() {
  const wrap = W && W.el.querySelector('[data-xw-sheetwrap]'); if (!wrap) return;
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  wrap.classList.remove('open');
}
const sheetOpen = () => !!(W && W.el.querySelector('[data-xw-sheetwrap].open'));
function setRot(deg) {
  W.rot = deg;
  const g = W.el.querySelector('[data-rot]');
  if (g) g.style.transform = `rotate(${deg.toFixed(3)}deg)`;
}
function restOn(rk) {
  const i = W.slices.findIndex((m) => m.rk === rk);
  if (i >= 0) setRot(-i * (360 / W.slices.length));
}

// the end of a spin: tonight's movie in a splash (its poster and title), then its screen from Movies. A tap skips the splash.
let splashT = 0;
function showPick(m) {
  W.pick = m;
  const sp = W.el.querySelector('[data-xw-splash]'); if (!sp) return openMovie(m.rk);
  const full = (W.data.movies || []).find((x) => x.rk === m.rk) || m;
  const poster = withW(m.poster || full.poster, 500);
  sp.innerHTML = `<div class="xw-splash-in" data-xw-open>
    ${poster ? `<span class="xw-splash-poster"><img src="${esc(poster)}" alt="" draggable="false"></span>` : ''}
    <span class="xw-kick">${ic('star')}Tonight's movie${ic('star')}</span>
    <b class="xw-splash-t">${esc(m.title || full.title || '')}</b>
    ${m.year || full.year ? `<span class="xw-splash-y">${esc(String(m.year || full.year))}</span>` : ''}
  </div>`;
  sp.classList.add('on');
  import('./movies.js').then((mv) => mv.warmMovie && mv.warmMovie(m.rk)).catch(() => {});
  clearTimeout(splashT);
  splashT = setTimeout(() => { if (W && W.pick === m) openMovie(m.rk); }, 2600);
}
function hideSplash() { clearTimeout(splashT); const sp = W && W.el.querySelector('[data-xw-splash]'); if (sp) sp.classList.remove('on'); }
// the movie's screen, the same one as in Movies, over the wheel; its Back closes it
async function openMovie(rk) {
  hideSplash();
  if (!W || !rk || W.el.querySelector('.xw-movie')) return;
  const host = document.createElement('div'); host.className = 'xw-movie';
  W.el.appendChild(host);
  try {
    const mv = await import('./movies.js');
    if (!W || !host.isConnected) return;
    await mv.mountMovies(host, { view: 'details', rk, exit: () => closeMovie(host) });
  } catch (err) { console.error(err); host.remove(); return; }
  requestAnimationFrame(() => host.classList.add('in'));
}
function closeMovie(host) {
  host.classList.remove('in'); host.classList.add('out');
  setTimeout(() => host.remove(), 320);
}

function spinTo(rk) {
  return new Promise((resolve) => {
    const n = W.slices.length; const seg = 360 / n;
    const i = Math.max(0, W.slices.findIndex((m) => m.rk === rk));
    const jitter = (Math.random() - 0.5) * seg * 0.6;
    const base = W.rot;
    const turns = 6 + Math.floor(Math.random() * 2);
    // always forward (clockwise): to the slice, plus `turns` full turns
    const target = base + ((((-i * seg + jitter - base) % 360) + 360) % 360) + 360 * turns;
    const dur = 6200 + Math.random() * 900;
    const t0 = performance.now();
    const ease = (p) => 1 - Math.pow(1 - p, 4.2);
    const ptr = W.el.querySelector('[data-xw-ptr]');
    let last = Math.floor((base + seg / 2) / seg);
    W.el.classList.add('spinning');
    const step = (now) => {
      if (!W) return resolve();
      const p = Math.min(1, (now - t0) / dur);
      const a = base + (target - base) * ease(p);
      setRot(a);
      const k = Math.floor((a + seg / 2) / seg);
      if (k !== last) {
        last = k; tick();
        if (ptr) { ptr.classList.remove('flick'); void ptr.getBoundingClientRect(); ptr.classList.add('flick'); }
      }
      if (p < 1) requestAnimationFrame(step);
      else { W.el.classList.remove('spinning'); resolve(); }
    };
    requestAnimationFrame(step);
  });
}

async function doSpin(again = false) {
  if (!W || W.spinning || !W.slices.length) return;
  ac();
  W.spinning = true;
  closeSheet();
  W.el.classList.add('busy');
  const res = await postJ(`${API}/spin`, { day: W.data.day, again }).catch(() => null);
  if (!W) return;
  W.el.classList.remove('busy');
  if (!res || !res.ok || !res.pick) {
    W.spinning = false;
    flash((res && res.error) || 'Could not spin. Try again.');
    return;
  }
  if (!W.slices.some((m) => m.rk === res.pick.rk)) { W.data = await getJ(`${API}?day=${W.data.day}`); W.spinning = false; paint(); return; }
  await spinTo(res.pick.rk);
  if (!W) return;
  chime(); confetti();
  W.data.today = { ...res.pick, day: W.data.day };
  W.data.picks = [...(W.data.picks || []).filter((p) => p.day !== W.data.day), { day: W.data.day, rk: res.pick.rk, title: res.pick.title }];
  W.spinning = false;
  paintDocks();
  setTimeout(() => { if (W) showPick(W.data.today); }, 700);
}
// a short note over the bottom of the screen
function flash(text) {
  const el = W && W.el; if (!el) return;
  let f = el.querySelector('.xw-flash');
  if (!f) { f = document.createElement('p'); f.className = 'xw-flash'; el.appendChild(f); }
  f.textContent = text; f.classList.add('on');
  clearTimeout(f._t); f._t = setTimeout(() => f.classList.remove('on'), 3200);
}

// ---------- confetti (one canvas, a few seconds) ----------
function confetti() {
  const cv = W && W.el.querySelector('[data-xw-confetti]'); if (!cv) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = cv.clientWidth; const h = cv.clientHeight;
  cv.width = w * dpr; cv.height = h * dpr;
  const cx = cv.getContext('2d'); cx.scale(dpr, dpr);
  const box = W.el.querySelector('[data-xw-wheel]').getBoundingClientRect();
  const ox = box.left + box.width / 2; const oy = box.top + box.height * 0.42;
  const cols = ['#E8323E', '#1F9D5B', '#F6D27A', '#FFFFFF', '#C8202C', '#7FD6A4'];
  const P = Array.from({ length: 150 }, () => {
    const a = Math.random() * Math.PI * 2; const v = 4 + Math.random() * 9;
    return { x: ox, y: oy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 6, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.4, s: 5 + Math.random() * 7, c: cols[(Math.random() * cols.length) | 0], star: Math.random() < 0.18 };
  });
  const t0 = performance.now();
  const frame = (now) => {
    const t = now - t0;
    cx.clearRect(0, 0, w, h);
    for (const p of P) {
      p.vy += 0.28; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      cx.save(); cx.translate(p.x, p.y); cx.rotate(p.r); cx.globalAlpha = Math.max(0, 1 - t / 3600); cx.fillStyle = p.c;
      if (p.star) { cx.beginPath(); for (let k = 0; k < 10; k++) { const rr = k % 2 ? p.s * 0.45 : p.s; const aa = (k * Math.PI) / 5; cx.lineTo(Math.cos(aa) * rr, Math.sin(aa) * rr); } cx.fill(); } else cx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      cx.restore();
    }
    if (t < 3700 && W) requestAnimationFrame(frame); else cx.clearRect(0, 0, w, h);
  };
  requestAnimationFrame(frame);
}

function onClick(e) {
  if (!W) return;
  if (e.target.matches('[data-xw-sheetwrap]')) return closeSheet();
  if (e.target.closest('.xw-movie')) return; // the movie's screen has its own buttons
  const t = e.target.closest('button, [data-xw-open]'); if (!t) return;
  if (t.matches('[data-xw-close]')) return closeWheel();
  if (t.matches('[data-xw-open]')) return openMovie((W.pick || W.data.today || {}).rk);
  if (W.spinning) return;
  if (t.matches('[data-xw-sheetx]')) return closeSheet();
  if (t.matches('[data-xw-sheet]')) return openSheet(t.dataset.xwSheet);
  if (t.matches('[data-xw-mode]')) return setMode(t.dataset.xwMode);
  if (W.mode === 'night') {
    if (t.matches('[data-xw-spin]')) return spinNight();
    if (t.matches('[data-xw-shuffle]')) return dealNight();
    if (t.matches('[data-xw-f]')) return openFilter(t.dataset.xwF);
    if (t.matches('[data-xw-fback]')) return closeFilter();
    if (t.matches('[data-xw-fset]')) return setFilter(t.dataset.xwFset, t.dataset.v || '', t.dataset.name || '');
    if (t.matches('[data-xw-unw]')) return setFilter('unwatched', W.night.f.unwatched ? '' : '1');
    return;
  }
  // the gold hub: a spin; once the day has its movie, the hub spins again (a new pick for tonight)
  if (t.matches('[data-xw-spin]')) return doSpin(!!W.data.today);
}

// Christmas mode is where the wheel opens from Dec 1 to Christmas Day (when it is offered); Movie Night the rest of the year.
export function defaultMode(d = new Date()) { return xmasOffered() && d.getMonth() === 11 && d.getDate() <= 25 ? 'xmas' : 'night'; }
export async function openWheel(opts = {}) {
  if (W) return;
  const mode = opts.mode === 'xmas' && xmasOffered() ? 'xmas' : opts.mode === 'night' ? 'night' : defaultMode();
  const el = document.createElement('div');
  el.className = `xw${lookFor(mode) === 'cinema' ? ' cinema' : ''}`; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Movie Wheel');
  el.innerHTML = `<div class="xw-bg"></div><div class="xw-loading">${mode === 'xmas' ? 'Dusting off the classics…' : 'Rolling out the red carpet…'}</div>`;
  document.body.appendChild(el);
  W = { el, mode, data: null, xmas: null, night: { f: loadF(), opts: null, deal: null, pick: null }, slices: [], rot: 0, spinning: false, pick: null, sig: wheelSig(), unsub: null };
  W.unsub = subscribe((type) => { if (type === 'settings' || type === 'snapshot') onSettings(); });
  el.addEventListener('click', onClick);
  el.addEventListener('input', onInput);
  requestAnimationFrame(() => el.classList.add('in'));
  const ok = await loadMode(mode);
  if (!W || W.el !== el || W.mode !== mode) return;
  if (!ok) { const l = el.querySelector('.xw-loading'); if (l) l.textContent = 'The wheel is not available right now.'; return; }
  W.rot = -Math.random() * 360;
  paint();
}
export function closeWheel() {
  if (!W) return;
  const { el, unsub } = W; W = null;
  if (unsub) unsub();
  clearTimeout(splashT);
  if (el.querySelector('.xw-movie')) import('./movies.js').then((m) => m.unmountMovies()).catch(() => {});
  el.classList.remove('in'); el.classList.add('out');
  setTimeout(() => el.remove(), 380);
}
export const isWheelOpen = () => !!W;

// For the Media page banner: today's line ("Tonight: Elf" or the countdown).
export async function wheelLine() {
  if (defaultMode() === 'night') return { mode: 'night' };
  try {
    const d = await getJ(`${API}?day=${today()}`);
    if (!d || !d.ok) return null;
    return { mode: 'xmas', today: d.today, daysLeft: d.daysLeft };
  } catch { return null; }
}

// ---------- modes ----------
async function loadMode(mode) {
  if (mode === 'xmas') {
    if (!W.xmas) { try { W.xmas = await getJ(`${API}?day=${today()}`); } catch { W.xmas = null; } }
    if (!W || W.mode !== mode || !W.xmas || !W.xmas.ok) return false;
    W.data = W.xmas;
    return true;
  }
  if (!W.night.deal) await dealNight({ quiet: true });
  if (!W || W.mode !== mode || !W.night.deal) return false;
  W.data = nightData();
  return true;
}
async function setMode(mode) {
  if (!W || W.spinning || mode === W.mode) return;
  if (mode === 'xmas' && !xmasOffered()) return;
  W.mode = mode; W.pick = null;
  const ok = await loadMode(mode);
  if (!W || W.mode !== mode || !ok) return;
  paint();
}
async function onSettings() {
  if (!W) return;
  const sig = wheelSig();
  if (sig === W.sig) return;
  W.sig = sig;
  if (W.mode === 'xmas') {
    W.night.opts = null;
    if (!xmasOffered()) {
      if (!W.spinning) setMode('night');
      return;
    }
  }
  if (!W.data) return;
  W.el.classList.toggle('cinema', lookFor(W.mode) === 'cinema');
  W.el.classList.toggle('has-modes', xmasOffered());
  paintDocks();
  if (W.mode === 'night' && !W.spinning) {
    const f = W.night.f;
    const opts = await getJ(`/api/movie-wheel/options?${new URLSearchParams(f.library ? { library: f.library } : {})}`).catch(() => null);
    if (!W || W.mode !== 'night' || !opts || !opts.ok) return;
    W.night.opts = opts;
    const dropped = f.library && !(opts.libraries || []).some((l) => l.toLowerCase() === f.library.toLowerCase());
    if (dropped) {
      delete f.library; delete f.genre; delete f.decade; delete f.actor; delete f.actorName;
      saveF();
      await dealNight();
      return;
    }
    if (sheetOpen()) {
      const flt = W.el.querySelector('.xw-filter');
      const side = W.el.querySelector('[data-xw-side]');
      if (side && flt && flt.dataset.k === 'library') side.innerHTML = `<div class="xw-filter" data-k="library">${filterHtml('library')}</div>`;
    }
  }
}

// ---------- Movie Night ----------
const LS_F = 'sh.wheel.night.v1';
const RATED = [
  ['', 'Any rating', ''],
  ['60', '60%+', 'Fresh'],
  ['70', '70%+', 'Good'],
  ['80', '80%+', 'Great'],
  ['90', '90%+', 'Acclaimed'],
];
const RATED_MAP = Object.fromEntries(RATED.map(([v, label, sub]) => [v, { label, sub }]));
function loadF() {
  try {
    const f = JSON.parse(localStorage.getItem(LS_F) || '{}');
    if (!f || typeof f !== 'object') return {};
    if (f.rated && !RATED_MAP[String(f.rated)]) delete f.rated;
    return f;
  } catch { return {}; }
}
function saveF() { try { localStorage.setItem(LS_F, JSON.stringify(W.night.f)); } catch { /* full */ } }
const nightData = () => ({ day: today(), daysLeft: null, movies: (W.night.deal && W.night.deal.movies) || [], today: W.night.pick, picks: [] });
async function dealNight({ quiet = false } = {}) {
  if (!W || W.spinning) return;
  const f = W.night.f;
  const q = new URLSearchParams();
  for (const k of ['library', 'genre', 'decade', 'actor', 'rated']) if (f[k]) q.set(k, f[k]);
  if (f.unwatched) q.set('unwatched', '1');
  const [deal, opts] = await Promise.all([
    getJ(`/api/movie-wheel/deal?${q}`).catch(() => null),
    W.night.opts && W.night.opts.library === (f.library || W.night.opts.library) ? W.night.opts : getJ(`/api/movie-wheel/options?${new URLSearchParams(f.library ? { library: f.library } : {})}`).catch(() => null),
  ]);
  if (!W) return;
  if (opts && opts.ok) {
    W.night.opts = opts;
    if (f.library && !(opts.libraries || []).some((l) => l.toLowerCase() === f.library.toLowerCase())) {
      delete f.library;
      saveF();
    }
  }
  if (!deal || !deal.ok) { if (!quiet) toastSide(deal && deal.error ? deal.error : 'Plex is not answering. Try again.'); return; }
  W.night.deal = deal; W.night.pick = null; W.pick = null;
  if (quiet) return;
  W.data = nightData();
  repaintWheel();
  if (sheetOpen()) W.el.querySelector('[data-xw-side]').innerHTML = nightHtml();
}
function toastSide(text) {
  if (!sheetOpen()) return flash(text);
  const s = W.el.querySelector('[data-xw-side]');
  s.querySelectorAll('.xw-err').forEach((e) => e.remove());
  s.insertAdjacentHTML('beforeend', `<p class="xw-err">${esc(text)}</p>`);
}
function filterValue(k) {
  const f = W.night.f; const o = W.night.opts || {};
  if (k === 'library') return f.library || o.library || 'Movies';
  if (k === 'genre') return f.genre || 'Any genre';
  if (k === 'decade') return f.decade ? `${f.decade}s` : 'Any year';
  if (k === 'actor') return f.actorName || 'Anyone';
  if (k === 'rated') {
    const r = RATED_MAP[String(f.rated || '')];
    return r && f.rated ? `RT ${r.label}` : 'Any rating';
  }
  return '';
}
function nightHtml() {
  const f = W.night.f; const deal = W.night.deal || { total: 0, movies: [] };
  const row = (k, label) => `<button type="button" class="xw-frow${f[k] && k !== 'library' ? ' set' : ''}" data-xw-f="${k}"><span>${label}</span><b>${esc(filterValue(k))}</b>${ic('chev')}</button>`;
  const n = deal.movies.length;
  return `<div class="xw-night-in">
    <span class="xw-kick">${ic('star')}Build tonight's wheel${ic('star')}</span>
    <div class="xw-frows">
      ${row('library', 'Library')}${row('genre', 'Genre')}${row('decade', 'Year')}${row('actor', 'Actor')}${row('rated', 'Rating')}
      <button type="button" class="xw-frow tog${f.unwatched ? ' set' : ''}" data-xw-unw aria-pressed="${!!f.unwatched}"><span>Only movies we haven't watched</span><i class="xw-sw${f.unwatched ? ' on' : ''}"></i></button>
    </div>
    <div class="xw-count">${n ? `<span><b>${n}</b> of ${deal.total.toLocaleString()} movies on the wheel</span><button type="button" class="xw-shuf" data-xw-shuffle>${ic('shuffle')}<span>Shuffle</span></button>` : '<span>No movies match. Try fewer choices.</span>'}</div>
    <button type="button" class="xw-spin" data-xw-spin ${n ? '' : 'disabled'}><span>Spin the wheel</span></button>
  </div>`;
}
function chip(k, v, label, sub, on, prefix = '') {
  return `<button type="button" class="xw-fchip${on ? ' on' : ''}" data-xw-fset="${k}" data-v="${esc(String(v))}"${k === 'actor' ? ` data-name="${esc(label)}"` : ''}>${prefix}${esc(label)}${sub ? `<i>${esc(sub)}</i>` : ''}</button>`;
}
function filterHtml(k) {
  const f = W.night.f; const o = W.night.opts || { libraries: [], genres: [], decades: [] };
  const head = (t) => `<div class="xw-fhead"><button type="button" class="xw-round sm" data-xw-fback aria-label="Back">${ic('back')}</button><span>${t}</span></div>`;
  if (k === 'library') return `${head('Library')}<div class="xw-fchips">${o.libraries.map((l) => chip('library', l, l, '', (f.library || o.library) === l)).join('')}</div>`;
  if (k === 'genre') return `${head('Genre')}<div class="xw-fchips">${chip('genre', '', 'Any genre', '', !f.genre)}${o.genres.map((g) => chip('genre', g.name, g.name, String(g.n), f.genre === g.name)).join('')}</div>`;
  if (k === 'decade') return `${head('Year')}<div class="xw-fchips">${chip('decade', '', 'Any year', '', !f.decade)}${o.decades.map((d) => chip('decade', d.decade, `${d.decade}s`, String(d.n), String(f.decade) === String(d.decade))).join('')}</div>`;
  if (k === 'rated') {
    const rtIcon = '<img class="xw-rt-ic" src="/img/ratings/rt-fresh.png" alt="" draggable="false">';
    return `${head('Rotten Tomatoes')}<div class="xw-fchips col">${RATED.map(([v, l, sub]) => chip('rated', v, l, sub, String(f.rated || '') === v, v ? rtIcon : '')).join('')}</div>`;
  }
  if (k === 'actor') {
    return `${head('Actor')}<label class="xw-asearch">${ic('search')}<input type="search" autocomplete="off" spellcheck="false" maxlength="60" placeholder="Search actors" data-xw-aq aria-label="Search actors"></label>
      <div class="xw-fchips">${chip('actor', '', 'Anyone', '', !f.actor)}${f.actor ? chip('actor', f.actor, f.actorName || 'Actor', '', true) : ''}</div>
      <div class="xw-actors" data-xw-actors></div>`;
  }
  return '';
}
function openFilter(k) {
  const side = W.el.querySelector('[data-xw-side]');
  side.innerHTML = `<div class="xw-filter" data-k="${k}">${filterHtml(k)}</div>`;
  if (k === 'actor') { const i = side.querySelector('[data-xw-aq]'); if (i) setTimeout(() => i.focus(), 60); }
}
function closeFilter() { const side = W.el.querySelector('[data-xw-side]'); if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); side.innerHTML = nightHtml(); }
async function setFilter(k, v, name) {
  const f = W.night.f;
  if (k === 'actor') { if (v) { f.actor = v; f.actorName = name; } else { delete f.actor; delete f.actorName; } }
  else if (k === 'library') { f.library = v; delete f.genre; delete f.decade; delete f.actor; delete f.actorName; W.night.opts = null; }
  else if (v) f[k] = v; else delete f[k];
  saveF();
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  await dealNight();
}
let aqT = 0; let aqSeq = 0;
function onInput(e) {
  if (!W || !e.target.matches('[data-xw-aq]')) return;
  clearTimeout(aqT);
  const q = e.target.value.trim();
  aqT = setTimeout(async () => {
    const my = ++aqSeq;
    const box = W && W.el.querySelector('[data-xw-actors]'); if (!box) return;
    if (q.length < 2) { box.innerHTML = ''; return; }
    const lib = W.night.f.library || (W.night.opts && W.night.opts.library) || '';
    const j = await getJ(`/api/movie-wheel/actors?${new URLSearchParams({ library: lib, q })}`).catch(() => null);
    if (!W || my !== aqSeq || !box.isConnected) return;
    const list = (j && j.actors) || [];
    box.innerHTML = list.length ? list.map((a) => `<button type="button" class="xw-actor" data-xw-fset="actor" data-v="${esc(a.key)}" data-name="${esc(a.name)}"><span class="xw-actor-img"${a.photo ? ` style="background-image:url('${esc(a.photo)}')"` : ''}></span><b>${esc(a.name)}</b></button>`).join('') : '<p class="xw-hint">No actors found</p>';
  }, 220);
}
async function spinNight() {
  if (!W || W.spinning || !W.slices.length) return;
  ac();
  const cur = W.night.pick;
  const choices = W.slices.filter((m) => !cur || m.rk !== cur.rk);
  const pick = (choices.length ? choices : W.slices)[Math.floor(Math.random() * (choices.length || W.slices.length))];
  W.spinning = true;
  closeSheet();
  await spinTo(pick.rk);
  if (!W) return;
  chime(); confetti();
  W.night.pick = pick; W.data.today = pick;
  W.spinning = false;
  paintDocks();
  setTimeout(() => { if (W) showPick(pick); }, 700);
}
