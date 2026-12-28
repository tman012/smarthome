// v2.9.273: a title's reviews, a person's page (bio and filmography), and the Movie Wheel's filters. open(kind, rk, tmdb) opens a
// title over the page; media.js passes it, so this file never imports it.
import { esc } from '../util.js';
import { IC } from './icons.js';
import { getJ } from './get-media.js';

const API = '/api/luma';

// ---------- Reviews ----------
const reviewsOf = new Map(); // 'movie|title|year' -> reviews, for this visit
const verdict = (r) => (r.critic && (r.fresh || r.rotten) ? `<span class="rv-v"><img src="/img/ratings/${r.fresh ? 'rt-fresh' : 'rt-rotten'}.png" alt="${r.fresh ? 'Fresh' : 'Rotten'}">${esc(r.score || (r.fresh ? 'Fresh' : 'Rotten'))}</span>` : r.score ? `<span class="rv-v">${esc(r.score)}</span>` : '');
const byline = (r) => `<span class="rv-by"><b>${esc(r.name || 'Anonymous')}</b><small>${esc([r.pub || (r.critic ? '' : 'Audience'), r.top ? 'Top critic' : ''].filter(Boolean).join(' · '))}</small></span>${verdict(r)}`;

// Fills [data-rev-slot] in root; nothing shows when there are none.
export async function paintReviews(root, item) {
  if (!item.title) return;
  const key = [item.kind, item.title, item.year].join('|');
  if (!reviewsOf.has(key)) {
    const q = new URLSearchParams({ title: item.title, detail: '1', ...(item.year ? { year: String(item.year) } : {}), ...(item.kind === 'show' ? { type: 'tv' } : {}) });
    const d = await getJ(`${API}/reviews?${q}`).catch(() => null);
    if (!d || !Array.isArray(d.reviews)) return;
    reviewsOf.set(key, d.reviews);
  }
  const list = reviewsOf.get(key);
  const slot = root.querySelector('[data-rev-slot]');
  if (!slot || !list.length) return;
  slot.innerHTML = `<section class="ld-sec"><h2>Reviews</h2><div class="rv-rail">${list.map((r, i) => `<button type="button" class="rv-card" data-rev="${i}">
    <span class="rv-top">${byline(r)}</span><span class="rv-text">${r.spoilers ? 'Contains spoilers. Tap to read.' : esc(r.text)}</span></button>`).join('')}</div></section>`;
  slot.onclick = (e) => {
    const b = e.target.closest('[data-rev]');
    if (!b) return;
    item.ctx.haptic(6);
    const sheet = item.ctx.openSheet({ title: 'Reviews', stack: true, full: true, html: `<div class="rv-list">${list.map((r) => `<article class="rv-full"><div class="rv-top">${byline(r)}</div>${r.spoilers ? '<p class="gm-note l">Contains spoilers</p>' : ''}<p>${esc(r.text)}</p>${r.date ? `<small>${esc(day(r.date))}</small>` : ''}</article>`).join('')}</div>` });
    const at = sheet.body.querySelectorAll('.rv-full')[Number(b.dataset.rev)];
    if (at && Number(b.dataset.rev)) at.scrollIntoView();
  };
}
function day(d) {
  const t = new Date(`${String(d).slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(t.getTime()) ? '' : t.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

// ---------- A person ----------
const GROUPS = [['acting', 'Acting'], ['directing', 'Directing'], ['crew', 'Crew'], ['self', 'As themselves']];
const ini = (n) => esc(String(n || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase());
const face = (src, name) => `<span class="pp-face">${src ? `<img src="${esc(src)}" alt="" loading="lazy">` : ini(name)}</span>`;

export const personRowHtml = (p) => `<button type="button" class="ls-row" data-person="${p.id}" data-person-name="${esc(p.name)}">${face(p.photo, p.name)}<span class="ls-row-tx"><b>${esc(p.name)}</b><small>${esc([p.known, p.titles].filter(Boolean).join(' · '))}</small></span></button>`;

// who: { id } from search, or { name, kind, tmdb } from a title's cast
export async function openPersonSheet({ who, name, ctx, open }) {
  const sheet = ctx.openSheet({ title: name, stack: true, full: true, html: '<div class="gm-wait"><div class="lpb-spin lg"></div></div>' });
  const { body } = sheet;
  let d = null;
  let group = '';
  let sort = 'known';
  const load = async () => {
    d = await getJ(who.id ? `${API}/person/${who.id}` : `${API}/person?${new URLSearchParams({ name: who.name, kind: who.kind, tmdb: String(who.tmdb || '') })}`).catch(() => null);
    if (!body.isConnected) return;
    if (!d || !d.credits) { body.innerHTML = '<div class="m-empty">Couldn’t load this person.</div><div class="gm-foot"><button type="button" class="m-act-btn" data-pp-retry>Try Again</button></div>'; return; }
    const has = GROUPS.filter(([g]) => d.credits.some((c) => c.in.includes(g)));
    const main = /direct/i.test(d.known) ? 'directing' : /^act/i.test(d.known) || !d.known ? 'acting' : 'crew';
    group = (has.find(([g]) => g === main) || has[0] || ['acting'])[0];
    paint(has);
  };
  const paint = (has = GROUPS.filter(([g]) => d.credits.some((c) => c.in.includes(g)))) => {
    const list = d.credits.filter((c) => c.in.includes(group));
    if (sort === 'new') list.sort((a, b) => (b.year || 9999) - (a.year || 9999));
    const life = [d.born && `Born ${day(d.born)}`, d.died && `Died ${day(d.died)}`, d.place].filter(Boolean);
    const wide = !!body.querySelector('.ld-plot:not(.clamp)');
    body.innerHTML = `<div class="pp-top">${face(d.photo, d.name)}<div>${life.map((x) => `<small>${esc(x)}</small>`).join('')}</div></div>
      ${d.bio ? `<p class="ld-plot${wide ? '' : ' clamp'}">${esc(d.bio)}</p>${d.bio.length > 180 && !wide ? '<button type="button" class="ld-more-btn" data-pp-more>More</button>' : ''}` : ''}
      ${has.length > 1 ? `<div class="gm-chips pp-chips">${has.map(([g, l]) => `<button type="button" class="m-chip${g === group ? ' on' : ''}" data-pp-g="${g}">${l}</button>`).join('')}</div>` : ''}
      <div class="lib-bar"><span>${list.length} ${list.length === 1 ? 'title' : 'titles'}</span><button type="button" class="m-chip" data-pp-sort>${sort === 'new' ? 'Newest first' : 'Best known first'}</button></div>
      ${list.length ? `<div class="m-poster-grid pp-grid">${list.map((c) => `<button type="button" class="m-poster" data-pp-open="${c.kind}:${esc(c.rk || '')}:${c.tmdb}"><span class="m-poster-art">${c.poster ? `<img src="${esc(c.poster)}" alt="" loading="lazy">` : ''}${c.rk ? `<i class="pp-own" role="img" aria-label="In library">${IC.check(12)}</i>` : ''}</span><b>${esc(c.title)}</b><small>${esc([c.year, c.role].filter(Boolean).join(' · '))}</small></button>`).join('')}</div>` : '<div class="m-empty">No titles found.</div>'}`;
  };
  body.addEventListener('click', (e) => {
    const hit = (a) => e.target.closest(`[data-pp-${a}]`);
    let b;
    if ((b = hit('open'))) { ctx.haptic(6); const [k, rk, t] = b.dataset.ppOpen.split(':'); open(k, rk, t); return; }
    if ((b = hit('g'))) { ctx.haptic(6); group = b.dataset.ppG; paint(); return; }
    if (hit('sort')) { ctx.haptic(6); sort = sort === 'new' ? 'known' : 'new'; paint(); return; }
    if ((b = hit('more'))) { body.querySelector('.ld-plot').classList.remove('clamp'); b.remove(); return; }
    if (hit('retry')) { body.innerHTML = '<div class="gm-wait"><div class="lpb-spin lg"></div></div>'; load(); }
  });
  load();
}

// ---------- The Movie Wheel's filters ----------
// Kept for this visit to the app. An actor's key belongs to its library, so another library starts the other choices over.
export const wheelChoice = { library: '', genre: '', decade: '', actor: null, rated: '', unwatched: false };
let opts = null;
const RATED = [['', 'Any rating'], ['60', '60% and up'], ['70', '70% and up'], ['80', '80% and up'], ['90', '90% and up']];

export const wheelQuery = () => new URLSearchParams(Object.entries({ ...wheelChoice, actor: wheelChoice.actor ? wheelChoice.actor.key : '', unwatched: wheelChoice.unwatched ? '1' : '' }).filter(([, v]) => v)).toString();
export const wheelFiltered = () => !!(wheelChoice.genre || wheelChoice.decade || wheelChoice.actor || wheelChoice.rated || wheelChoice.unwatched);
export const clearWheel = (library = wheelChoice.library) => Object.assign(wheelChoice, { library, genre: '', decade: '', actor: null, rated: '', unwatched: false });

export function wheelFilterHtml(library, off) {
  const w = wheelChoice;
  const chip = (k, label, on) => `<button type="button" class="m-chip${on ? ' on' : ''}" data-wf="${k}"${off ? ' disabled' : ''}>${esc(label)}</button>`;
  return `<div class="wf-chips">${chip('library', w.library || library || 'Library', false)}${chip('genre', w.genre || 'Genre', w.genre)}${chip('decade', w.decade ? `${w.decade}s` : 'Decade', w.decade)}${chip('actor', w.actor ? w.actor.name : 'Actor', w.actor)}${chip('rated', w.rated ? `${w.rated}%+` : 'Rating', w.rated)}<button type="button" class="m-chip${w.unwatched ? ' on' : ''}" data-wf="unwatched" aria-pressed="${w.unwatched}"${off ? ' disabled' : ''}>Unwatched</button></div>`;
}

export async function pickWheelFilter(kind, ctx, done) {
  const w = wheelChoice;
  if (kind === 'unwatched') { w.unwatched = !w.unwatched; done(); return; }
  const titles = { library: 'Library', genre: 'Genre', decade: 'Decade', actor: 'Actor', rated: 'Rotten Tomatoes Rating' };
  const sheet = ctx.openSheet({ title: titles[kind], stack: true, html: '<div class="m-empty">Loading…</div>' });
  const choose = (v) => {
    ctx.haptic(6);
    ctx.closeSheet();
    if (kind === 'library') clearWheel(v); else w[kind] = v;
    done();
  };
  const chips = (list, now) => {
    sheet.body.innerHTML = `<div class="gm-chips">${list.map(([v, l, n]) => `<button type="button" class="m-chip${v === now ? ' on' : ''}" data-v="${esc(v)}">${esc(l)}${n ? ` <small>${n}</small>` : ''}</button>`).join('')}</div>`;
    sheet.body.addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) choose(b.dataset.v); });
  };
  if (kind === 'rated') { chips(RATED, w.rated); return; }
  if (kind === 'actor') { actorSearch(sheet, choose); return; }
  if (!opts || opts.asked !== w.library) {
    const d = await getJ(`/api/movie-wheel/options${w.library ? `?library=${encodeURIComponent(w.library)}` : ''}`).catch(() => null);
    if (!sheet.body.isConnected) return;
    if (!d || !d.ok || !d.total) { sheet.body.innerHTML = '<div class="m-empty">Plex couldn’t list the choices. Try again in a moment.</div>'; return; }
    opts = { ...d, asked: w.library };
  }
  if (kind === 'library') chips(opts.libraries.map((l) => [l, l]), opts.library);
  else if (kind === 'genre') chips([['', 'Any genre'], ...opts.genres.map((g) => [g.name, g.name, g.n])], w.genre);
  else chips([['', 'Any decade'], ...opts.decades.map((x) => [String(x.decade), `${x.decade}s`, x.n])], w.decade);
}

function actorSearch(sheet, choose) {
  const w = wheelChoice;
  sheet.body.innerHTML = `${w.actor ? `<div class="gm-chips" style="margin-bottom:12px"><button type="button" class="m-chip on" data-any>${esc(w.actor.name)}</button><button type="button" class="m-chip" data-any>Any actor</button></div>` : ''}
    <input type="search" class="ls-input" placeholder="Actor’s name" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search" data-wf-q><div class="wf-actors" data-wf-out></div>`;
  const input = sheet.body.querySelector('[data-wf-q]');
  const out = sheet.body.querySelector('[data-wf-out]');
  let timer = 0;
  let asked = 0;
  let found = [];
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    const mine = ++asked;
    if (q.length < 2) { out.innerHTML = ''; return; }
    timer = setTimeout(async () => {
      const d = await getJ(`/api/movie-wheel/actors?${new URLSearchParams({ q, ...(w.library ? { library: w.library } : {}) })}`).catch(() => null);
      if (mine !== asked || !out.isConnected) return;
      found = (d && d.actors) || [];
      out.innerHTML = found.length ? found.map((a, i) => `<button type="button" class="ls-row" data-a="${i}">${face(a.photo, a.name)}<span class="ls-row-tx"><b>${esc(a.name)}</b></span></button>`).join('')
        : `<div class="m-empty">${d ? 'Nobody by that name in this library.' : 'Couldn’t search actors right now.'}</div>`;
    }, 250);
  });
  sheet.body.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (a) { const x = found[Number(a.dataset.a)]; choose({ key: String(x.key), name: x.name }); return; }
    if (e.target.closest('[data-any]')) choose(e.target.closest('[data-any]').classList.contains('on') ? w.actor : null);
  });
}
