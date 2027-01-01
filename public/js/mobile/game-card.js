// A game being played, as Game Day's own scoreboard card (sports-hub app.js `card`): each team's logo, record, score and timeouts, the
// clock, down and network between them, the ball beside the team that has it, and where it is on the field.
// g: one of /api/games/upcoming. g.live is Game Day's word on it; without it the card has what the schedule knows.
import { esc, clamp } from '../util.js';

const BALL = '<svg class="gc-ball" viewBox="0 0 26 16" role="img" aria-label="Has the ball"><ellipse cx="13" cy="8" rx="12" ry="7" fill="#fff"/><path d="M9 8h8M11 6.3v3.4M13 6.3v3.4M15 6.3v3.4" stroke="#0b1222" stroke-width="1.2" stroke-linecap="round"/></svg>';

const rgb = (h) => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const lum = (c) => { const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
// The glow in a team's corner: its color, its other one when that is too dark to see on navy, else its color lifted a little.
function glow(t) {
  const p = rgb(t.color); const a = rgb(t.alt);
  if (p && lum(p) >= 0.045) return p;
  if (a && lum(a) >= 0.045 && lum(a) < 0.8) return a;
  return p && p.map((v) => Math.round(v + (255 - v) * 0.3 * (lum(p) < 0.02 ? 1 : 0.6)));
}

function plain(g) {
  const side = (t, k) => ({ ...t, timeouts: t.timeouts ?? null, ball: g.possession === k });
  const us = side(g.us, 'us'); const opp = side(g.opp, 'opp');
  return { away: g.prep === 'at' ? us : opp, home: g.prep === 'at' ? opp : us, clock: g.clock || 'Live', down: g.downDistance || '', spot: '', network: g.network || '' };
}

// 0 is the away team's goal line, on the left, and 100 the home team's.
function field(v) {
  const dir = v.away.ball ? 1 : v.home.ball ? -1 : 0;
  if (!dir) return '';
  const up = (x) => String(x || '').toUpperCase();
  const m = /^(\S+)\s+(\d{1,2})$/.exec(String(v.spot || '').trim());
  let x = /^50$/.test(String(v.spot || '').trim()) ? 50 : null;
  if (m) x = up(m[1]) === up(v.away.abbr) ? Number(m[2]) : up(m[1]) === up(v.home.abbr) ? 100 - Number(m[2]) : null;
  if (x == null && v.yardLine != null) x = 100 - v.yardLine;
  if (x == null || !(x >= 0 && x <= 100)) return '';
  const first = /goal/i.test(v.down) ? (dir > 0 ? 100 : 0) : v.distance != null && v.down ? clamp(x + dir * v.distance, 0, 100) : null;
  const tail = clamp(x - dir * 14, 0, 100);
  return `<span class="gc-f" role="img" aria-label="Ball on ${esc(v.spot || 'the field')}"><span class="gc-bar">${v.redZone ? `<i class="gc-rz" style="left:${dir > 0 ? 80 : 0}%"></i>` : ''}${first != null ? `<i class="gc-fd" style="left:${first}%"></i>` : ''}<i class="gc-ar ${dir > 0 ? 'r' : 'l'}" style="left:${Math.min(x, tail)}%;width:${Math.abs(x - tail)}%"></i><i class="gc-los" style="left:${x}%"></i></span>
    <span class="gc-yl"><i style="left:20%">20</i><i style="left:50%">50</i><i style="left:80%">20</i></span></span>`;
}

export function gameCard(g) {
  const v = g.live || plain(g);
  const team = (t) => `<span class="gc-t">${t.logo ? `<img src="${esc(t.logo)}" alt="">` : ''}<b>${t.rank ? `<small>${esc(t.rank)}</small>` : ''}${esc(t.abbr || t.name || '')}</b><small>${esc(t.record || '')}</small></span>`;
  const score = (t, side) => `<span class="gc-s ${side}"><span class="gc-n">${esc(t.score || 0)}${t.ball ? BALL : ''}</span>${t.timeouts >= 0 && t.timeouts != null ? `<span class="gc-to" role="img" aria-label="${esc(t.timeouts)} timeouts left">${[0, 1, 2].map((i) => `<i${i < t.timeouts ? ' class="on"' : ''}></i>`).join('')}</span>` : ''}</span>`;
  const ga = glow(v.away); const gh = glow(v.home);
  return `<button type="button" class="hm-play gc" data-game="${esc(g.live ? `${g.live.league}:${g.live.id}` : '')}" style="--ga:${(ga || [0, 0, 0]).join()};--gh:${(gh || [0, 0, 0]).join()}">
    <span class="gc-r">${team(v.away)}${score(v.away, 'l')}<span class="gc-m"><span class="gc-c"><i></i>${esc(v.clock)}</span>${v.down ? `<small>${esc(v.down)}</small>` : ''}${v.spot ? `<small>${esc(v.spot)}</small>` : ''}${v.network ? `<em>${esc(v.network)}</em>` : ''}</span>${score(v.home, 'r')}${team(v.home)}</span>${field(v)}</button>`;
}
