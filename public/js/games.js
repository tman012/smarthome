// Next-game cards on Home, and a full-screen live takeover after a minute idle.
import { esc } from './util.js';
import { store, subscribe } from './store.js';
import { closeSheet, sheetOpen, openSheet, svg, backRow, bindBack, closeAllSheets, sleepSheets, wakeSheets } from './sheet.js';

const SLOTS = ['game1', 'game2'];
const FINAL_HOLD_MS = 90 * 1000;

let els = {};
let onChange = () => {};
let slots = { game1: null, game2: null };
let timer = 0;
let started = false;
let overlay = null;
let overlaySlot = '';
let finalTimer = 0;
let finalSeen = 0;
let swapTimer = 0;

export function gameReady(id) {
  return !!(slots[id] && slots[id].us && slots[id].opp);
}

export function liveSlots() {
  return SLOTS.filter((id) => slots[id] && slots[id].state === 'in' && slots[id].us && slots[id].opp);
}

export function liveOpen() {
  return !!(overlay && !overlay.hidden);
}

function recs(t) {
  const rec = t.record ? `<span class="gc-rec">${esc(t.record)}</span>` : '';
  const sub = t.subrecord ? `<span class="gc-sub">${esc(t.subrecord)}</span>` : '';
  return `<span class="gc-recs">${rec}${sub}</span>`;
}

function timeouts(t, state) {
  if (state !== 'in' || t.timeouts == null) return '';
  const n = Math.max(0, Math.min(3, Number(t.timeouts) || 0));
  const dots = [0, 1, 2].map((i) => `<i class="gc-to${i < n ? ' on' : ''}"></i>`).join('');
  return `<span class="gc-tos" aria-hidden="true">${dots}</span>`;
}

function logoFallbackSrc(t, g) {
  if (!t) return '';
  const q = new URLSearchParams();
  q.set('league', (g && g.league === 'cfb') ? 'cfb' : 'nfl');
  if (t.abbr) q.set('abbr', t.abbr);
  if (t.id) q.set('id', String(t.id));
  return (t.abbr || t.id) ? `/api/games/logo?${q.toString()}` : '';
}

function logoImg(cls, t, g, attrs = '') {
  const src = (t && t.logo) || '';
  const fb = logoFallbackSrc(t, g);
  const first = src || fb;
  if (!first) return `<span class="${cls} ph"></span>`;
  const data = (fb && fb !== first) ? ` data-fb="${esc(fb)}"` : '';
  return `<img class="${cls}" src="${esc(first)}" alt=""${attrs}${data}>`;
}

function teamForLogo(img, g) {
  if (!img || !g) return null;
  if (img.classList.contains('opp') || (img.closest && img.closest('.opp'))) return g.opp;
  return g.us;
}

function bindLogoFallback(root, g) {
  if (!root || !g) return;
  root.querySelectorAll('img.gc-logo, img.gc-bg, img.glo-logo, .glo-swap img').forEach((img) => {
    if (img.dataset.logoBound) return;
    img.dataset.logoBound = '1';
    img.addEventListener('error', function onErr() {
      const fb = img.getAttribute('data-fb') || logoFallbackSrc(teamForLogo(img, g), g);
      if (fb && !img.dataset.triedFb && img.getAttribute('src') !== fb) {
        img.dataset.triedFb = '1';
        img.src = fb;
        return;
      }
      img.removeEventListener('error', onErr);
      if (img.classList.contains('gc-bg') || (img.parentElement && img.parentElement.classList.contains('glo-swap'))) {
        img.remove();
        return;
      }
      const ph = document.createElement('span');
      ph.className = `${img.className} ph`;
      img.replaceWith(ph);
    });
  });
}

function teamCol(t, side, g) {
  const logo = logoImg('gc-logo', t, g, ' width="148" height="148"');
  const color = t.color ? ` style="--gc:${esc(t.color)}"` : '';
  const lost = g.state === 'post' && t.winner === false ? ' lost' : '';
  const score = t.score !== '' && t.score != null ? `<b class="gc-score${lost}">${esc(t.score)}</b>` : '';
  const rank = t.rank ? `<span class="gc-rank">${esc(String(t.rank))}</span> ` : '';
  const hasBall = g.state === 'in' && g.possession && String(g.possession) === String(t.id);
  const poss = hasBall ? `<i class="gc-poss" aria-hidden="true">•</i>` : '';
  return `<div class="gc-team ${side}"${color}>${logo}<i class="gc-acc"></i>${poss}${score}<b class="gc-name">${rank}${esc(t.name || '')}</b>${recs(t)}${timeouts(t, g.state)}</div>`;
}

function watermark(t, side, g) {
  if (!t || !(t.logo || logoFallbackSrc(t, g))) return '';
  return logoImg(`gc-bg ${side}`, t, g, ' aria-hidden="true"');
}

function usIsHome(g) {
  return !!(g && g.prep !== 'at');
}

function sides(g) {
  const homeUs = usIsHome(g);
  return {
    left: homeUs ? g.opp : g.us,
    right: homeUs ? g.us : g.opp,
    leftSide: homeUs ? 'opp away' : 'us away',
    rightSide: homeUs ? 'us home' : 'opp home',
  };
}

function middle(g) {
  const day = g.state === 'pre' && g.day ? `<span class="gc-day">${esc(g.day)}</span>` : '';
  const time = g.state === 'pre' && g.time ? `<span class="gc-kick">${esc(g.time)}</span>` : '';
  const date = g.state === 'pre' && g.far && g.date ? `<span class="gc-date">${esc(g.date)}</span>` : '';
  const whenEl = (day || time || date) ? `<div class="gc-when">${day}${time}${date}</div>` : '';
  const clock = g.clock ? `<span class="gc-clock">${esc(g.clock)}</span>` : '';
  const down = g.state === 'in' && g.downDistance ? `<span class="gc-down">${esc(g.downDistance)}</span>` : '';
  const where = g.venue ? `<span class="gc-where">${esc(g.venue)}</span>` : '';
  const tv = g.network ? `<span class="gc-tv">${esc(g.network)}</span>` : '';
  const odds = [];
  if (g.state === 'pre' && g.odds) odds.push(g.odds);
  if (g.state === 'pre' && g.overunder) odds.push(`O/U ${g.overunder}`);
  const oddsEl = odds.length ? `<span class="gc-odds">${esc(odds.join('  ·  '))}</span>` : '';
  return `<div class="gc-mid">${whenEl}${clock}${down}${where}${tv}${oddsEl}</div>`;
}

function html(g) {
  const s = sides(g);
  const live = g.state === 'in' ? `<i class="gc-live">LIVE</i>` : '';
  return `<div class="gc" data-state="${esc(g.state || 'pre')}">
  ${watermark(s.left, s.leftSide, g)}${watermark(s.right, s.rightSide, g)}
  <div class="gc-match">${teamCol(s.left, s.leftSide, g)}${middle(g)}${teamCol(s.right, s.rightSide, g)}</div>
  ${live}
</div>`;
}


function placeDay(root) {
  const mid = root && root.querySelector('.gc-mid');
  if (!mid) return;
  // The compact idle banner is too short for this shift: it was meant to sit
  // "Sunday" between large full-bleed logos and names, and on idle-fit it
  // shoves the venue/network lines off the bottom of the card.
  if (!root.closest('.game-wrap') || root.closest('.idle-fit')) {
    mid.style.transform = '';
    return;
  }
  const day = root.querySelector('.gc-day');
  if (!day) {
    mid.style.transform = '';
    return;
  }
  mid.style.transform = 'none';
  const logos = [...root.querySelectorAll('.gc-team .gc-logo')];
  const names = [...root.querySelectorAll('.gc-team .gc-name')];
  if (!logos.length || !names.length) return;
  const logoBottom = Math.max(...logos.map((el) => el.getBoundingClientRect().bottom));
  const nameTop = Math.min(...names.map((el) => el.getBoundingClientRect().top));
  if (!(nameTop > logoBottom)) return;
  const box = day.getBoundingClientRect();
  if (box.height < 1) return;
  const dayCenter = (box.top + box.bottom) / 2;
  const target = (logoBottom + nameTop) / 2;
  mid.style.transform = `translateY(${target - dayCenter}px)`;
}

function placeDays() {
  for (const id of SLOTS) {
    const el = els[id];
    if (el) placeDay(el);
  }
}

function paint(id) {
  const el = els[id];
  if (!el) return;
  const g = slots[id];
  const next = g ? html(g) : '';
  if (el.innerHTML !== next) el.innerHTML = next;
  if (g) {
    bindLogoFallback(el, g);
    placeDay(el);
    requestAnimationFrame(() => placeDay(el));
  }
}

function applyPayload(d) {
  if (!d || d.ok === false) return;
  let changed = false;
  for (const id of SLOTS) {
    const next = d[id] || null;
    if (JSON.stringify(next) !== JSON.stringify(slots[id])) {
      slots[id] = next;
      paint(id);
      changed = true;
    }
  }
  if (changed) onChange();
  if (liveOpen()) syncOverlay();
  arm(d.ttl);
}

async function load() {
  try {
    const res = await fetch('/api/games', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) throw new Error('games');
    const d = await res.json();
    applyPayload(d);
  } catch {
    arm(30000);
  }
}

function arm(ttl) {
  clearTimeout(timer);
  const wait = Math.max(8000, Math.min(Number(ttl) || 600000, 600000));
  timer = setTimeout(load, wait);
}

function ensureOverlay() {
  if (overlay) return overlay;
  overlay = document.createElement('div');
  overlay.id = 'glo';
  overlay.className = 'glo';
  overlay.hidden = true;
  overlay.innerHTML = `${backRow('Game Day')}<div class="glo-panel" role="dialog" aria-label="Game Day"></div>`;
  document.body.append(overlay);
  overlay.addEventListener('pointerdown', (e) => {
    if (e.target.closest && (e.target.closest('.glo-swap') || e.target.closest('[data-hub-back]'))) return;
  });
  overlay.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('[data-hub-back]')) {
      e.preventDefault();
      e.stopPropagation();
      hideLiveGame({ home: !overlay._fromSheets });
    }
  });
  overlay.addEventListener('click', (e) => {
    const btn = e.target.closest && e.target.closest('.glo-swap');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const id = btn.dataset.slot;
    if (id) showLiveGame(id, { fromSwap: true });
  });
  return overlay;
}

function barHtml(g) {
  const s = sides(g);
  const a = s.left && s.left.winProb != null ? Number(s.left.winProb) : null;
  const b = s.right && s.right.winProb != null ? Number(s.right.winProb) : null;
  if (a == null && b == null) return '';
  const left = Math.max(0, Math.min(100, Math.round((a != null ? a : 1 - (b || 0)) * 100)));
  const right = Math.max(0, 100 - left);
  const c1 = s.left.color || '#adc7ff';
  const c2 = s.right.color || '#8e8e93';
  return `<div class="glo-bar" aria-hidden="true"><div class="glo-bar-lab">Win Probability</div><div class="glo-bar-row"><span>${left}%</span><div class="glo-bar-track"><i style="width:${left}%;background:${esc(c1)}"></i><i style="width:${right}%;background:${esc(c2)}"></i></div><span>${right}%</span></div></div>`;
}

function lastPlayHtml(g) {
  if (!g.lastPlay) return '';
  const speed = 18 + Math.floor(g.lastPlay.length / 40) * 5;
  return `<div class="glo-play" style="--play-speed:${speed}s"><p>${esc(g.lastPlay)}</p></div>`;
}


function teamHasBall(t, g) {
  return !!(g && g.state === 'in' && g.possession && t && String(g.possession) === String(t.id));
}

function ballHtml() {
  return `<span class="glo-ball" aria-hidden="true"><svg viewBox="0 0 64 40"><ellipse cx="32" cy="20" rx="29" ry="17.2" fill="#f4efe4"/><path d="M11.2 12.6c-2.4 2.2-3.7 4.7-3.7 7.4s1.3 5.2 3.7 7.4" fill="none" stroke="#1c1a17" stroke-width="1.5" stroke-linecap="round"/><path d="M52.8 12.6c2.4 2.2 3.7 4.7 3.7 7.4s-1.3 5.2-3.7 7.4" fill="none" stroke="#1c1a17" stroke-width="1.5" stroke-linecap="round"/><path d="M20 20h24" fill="none" stroke="#1c1a17" stroke-width="1.7" stroke-linecap="round"/><path d="M26.2 15.4v9.2M32 15.1v9.8M37.8 15.4v9.2" fill="none" stroke="#1c1a17" stroke-width="1.55" stroke-linecap="round"/></svg></span>`;
}

function overlayTeam(t, side, g) {
  const logo = logoImg('glo-logo', t, g);
  const color = t.color ? ` style="--gc:${esc(t.color)}"` : '';
  const rank = t.rank ? `<span class="gc-rank">${esc(String(t.rank))}</span> ` : '';
  return `<div class="glo-id"${color}>${logo}<i class="gc-acc"></i><b class="glo-name">${rank}${esc(t.name || '')}</b>${recs(t)}${timeouts(t, g.state)}</div>`;
}

function overlayScore(t, g, lost, inwardBall, side) {
  const show = g.state === 'in' || g.state === 'post';
  if (!show) return '';
  const score = `<b class="glo-score${lost}">${esc(t.score || '0')}</b>`;
  const ball = teamHasBall(t, g) ? ballHtml() : '';
  const inner = inwardBall === 'after' ? `${score}${ball}` : `${ball}${score}`;
  const cls = side ? ` ${side}` : '';
  return `<div class="glo-score-wrap${cls}">${inner}</div>`;
}

function overlayHtml(g, other) {
  const s = sides(g);
  const live = g.state === 'in' ? `<i class="gc-live">LIVE</i>` : '';
  const clock = g.clock ? `<span class="glo-clock">${esc(g.clock)}</span>` : '';
  const tv = g.network ? `<span class="glo-tv">${esc(g.network)}</span>` : '';
  const down = g.state === 'in' && g.downDistance ? `<div class="glo-down">${esc(g.downDistance)}</div>` : '';
  const lostLeft = g.state === 'post' && s.left.winner === false ? ' lost' : '';
  const lostRight = g.state === 'post' && s.right.winner === false ? ' lost' : '';
  const swap = other && other.us
    ? `<button type="button" class="glo-swap" data-slot="${esc(other.slot)}" aria-label="${esc(other.us.name || 'Other game')}">${(other.us.logo || logoFallbackSrc(other.us, other)) ? logoImg('', other.us, other) : esc(other.us.name || '')}</button>`
    : '';
  const showScores = g.state === 'in' || g.state === 'post';
  const dash = showScores ? `<span class="glo-dash" aria-hidden="true">–</span>` : '';
  const clockRow = (clock || tv) ? `<div class="glo-clock-row">${clock}${tv}</div>` : '';
  const play = g.state === 'in' ? lastPlayHtml(g) : '';
  const info = (clockRow || down || play) ? `<div class="glo-info">${clockRow}${down}${play}</div>` : '';
  return `${watermark(s.left, s.leftSide, g)}${watermark(s.right, s.rightSide, g)}
    ${live}
    <div class="glo-match">
      <div class="glo-team ${s.leftSide}">${overlayTeam(s.left, s.leftSide, g)}</div>
      ${overlayScore(s.left, g, lostLeft, 'after', 'away')}
      ${dash}
      ${overlayScore(s.right, g, lostRight, 'before', 'home')}
      <div class="glo-team ${s.rightSide}">${overlayTeam(s.right, s.rightSide, g)}</div>
    </div>
    ${info}
    ${g.state === 'in' ? barHtml(g) : ''}
    ${swap}`;
}

function otherLive(id) {
  return liveSlots().map((s) => slots[s]).find((g) => g && g.slot !== id && g.state === 'in') || null;
}

function paintOverlay(g) {
  const root = ensureOverlay().querySelector('.glo-panel');
  if (!root || !g) return;
  root.innerHTML = overlayHtml(g, otherLive(g.slot));
  bindLogoFallback(root, g);
  const other = otherLive(g.slot);
  const swap = root.querySelector('.glo-swap');
  if (swap && other) bindLogoFallback(swap, other);
}

function setGameFull(on) {
  document.body.classList.toggle('game-full', on);
}

function clearFinal() {
  clearTimeout(finalTimer);
  finalTimer = 0;
  finalSeen = 0;
  clearTimeout(swapTimer);
  swapTimer = 0;
}

export function hideLiveGame({ home = false } = {}) {
  clearFinal();
  overlaySlot = '';
  if (overlay && !overlay.hidden) overlay.hidden = true;
  setGameFull(false);
  if (home) {
    closeAllSheets(true);
    import('./home.js').then((m) => { if (m.homeView() !== 'home') m.showHome(); }).catch(() => {});
  } else {
    wakeSheets();
  }
}

function openOverlay() {
  ensureOverlay();
  import('./nowplaying.js').then((m) => m.hideNowPlaying(true)).catch(() => {});
  import('./moviepl.js').then((m) => m.hideMovieNow(true)).catch(() => {});
  overlay._fromSheets = sheetOpen();
  if (sheetOpen()) sleepSheets();
  overlay.hidden = false;
  setGameFull(true);
}

function armBothLive(id) {
  clearTimeout(swapTimer);
  const others = liveSlots().filter((s) => s !== id);
  if (!others.length) return;
  swapTimer = setTimeout(() => { showLiveGame(others[0], { fromSwap: true }); }, 30000);
}

export function showLiveGame(prefer, opts = {}) {
  const live = liveSlots();
  const id = (prefer && live.includes(prefer)) ? prefer : (live[0] || '');
  const g = id && slots[id];
  if (!g || g.state !== 'in') {
    if (liveOpen() && slots[overlaySlot] && slots[overlaySlot].state === 'post') return syncOverlay();
    hideLiveGame({ home: true });
    return;
  }
  overlaySlot = id;
  clearFinal();
  paintOverlay(g);
  openOverlay();
  if (!opts.fromSwap) armBothLive(id);
}

function syncOverlay() {
  if (!liveOpen()) return;
  const live = liveSlots();
  const cur = slots[overlaySlot];
  if (cur && cur.state === 'in') {
    finalSeen = 0;
    paintOverlay(cur);
    armBothLive(overlaySlot);
    return;
  }
  if (cur && cur.state === 'post') {
    clearTimeout(swapTimer);
    paintOverlay(cur);
    finalSeen += 1;
    const done = cur.clock === 'Final' || cur.clock === 'Final/OT' || finalSeen >= 2;
    if (done && !finalTimer) {
      finalTimer = setTimeout(() => {
        finalTimer = 0;
        const next = live[0];
        if (next) showLiveGame(next);
        else hideLiveGame({ home: true });
      }, FINAL_HOLD_MS);
    }
    return;
  }
  if (live[0]) { showLiveGame(live[0]); return; }
  hideLiveGame({ home: true });
}

export function initGames(rootEls, opts) {
  if (started) return;
  started = true;
  els = rootEls || {};
  onChange = (opts && opts.onChange) || (() => {});
  document.addEventListener('sh:settings', () => { load(); });
  document.addEventListener('sh:idle-home', () => hideLiveGame());
  subscribe((type) => {
    if (type === 'games' && store.games) applyPayload(store.games);
  });
  import('./idle.js').then((m) => m.setIdleLiveHandlers({
    isLive: () => liveSlots().length > 0,
    show: () => showLiveGame(),
    open: () => liveOpen(),
    hide: () => hideLiveGame(),
  })).catch(() => {});
  load();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => placeDays()).catch(() => {});
  window.addEventListener('resize', placeDays);
  window.__shGames = {
    data: () => ({ ...slots }),
    show: (id) => { if (slots[id]) paint(id); requestAnimationFrame(placeDays); },
    showLive: (id) => showLiveGame(id),
    showOverlay: (g) => {
      if (g) {
        const slot = g.slot || 'game1';
        slots[slot] = g;
        overlaySlot = slot;
        paintOverlay(g);
        openOverlay();
      }
    },
    hide: () => hideLiveGame(),
    live: liveSlots,
  };
}

export function openSports({ onBack } = {}) {
  const games = SLOTS.map((id) => ({ id, g: slots[id] })).filter((x) => x.g);
  const cards = games.map(({ id, g }) => `<button type="button" class="sp-card" data-game="${id}">${html(g)}</button>`).join('');
  const sheet = openSheet({
    cls: 'hub sports',
    label: 'Sports',
    html: `${backRow('Sports')}<div class="sp-list">${cards}</div>`,
    page: true,
  });
  for (const { id, g } of games) {
    const root = sheet.el.querySelector(`[data-game="${id}"]`);
    if (root) bindLogoFallback(root, g);
  }
  sheet.el.addEventListener('click', (e) => {
    if (e.target.closest('[data-hub-back]')) { e.preventDefault(); sheet.close(); return; }
    const btn = e.target.closest('[data-game]');
    if (!btn) return;
    sheet._toGame = true;
    showLiveGame(btn.dataset.game);
  });
  return sheet;
}
