// v2.9.274: File Info for one copy of a movie, Fix Match for a movie or show, and the hold (long press) on Home's cards.
import { esc } from '../util.js';
import { IC } from './icons.js';
import { getJ, postJ } from './get-media.js';

const API = '/api/luma';

// ---------- File Info ----------
const gb = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : b ? `${Math.round(b / 1048576)} MB` : '');
const mins = (ms) => { const m = Math.round((ms || 0) / 60000); return !m ? '' : m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };

export async function openFileInfoSheet({ rk, library, title, ctx, onFix }) {
  const sheet = ctx.openSheet({ title: 'File Info', stack: true, full: true, html: '<div class="gm-wait"><div class="lpb-spin lg"></div></div>' });
  const { body } = sheet;
  const load = async () => {
    const d = await getJ(`${API}/fileinfo/${rk}`).catch(() => null);
    if (!body.isConnected) return;
    if (!d || !d.versions) { body.innerHTML = '<div class="m-empty">Couldn’t load the file info.</div><div class="gm-foot"><button type="button" class="m-act-btn" data-fi-retry>Try Again</button></div>'; return; }
    const tracks = (name, list, tick) => (list.length ? `<h3 class="gm-h">${name}</h3><ul class="fi-tracks">${list.map((s) => `<li>${esc(s.name)}${[tick && s.on && 'Playing by default', s.forced && 'Forced', s.external && 'Separate file'].filter(Boolean).map((t) => ` <small>${t}</small>`).join('')}</li>`).join('')}</ul>` : '');
    body.innerHTML = `<p class="gm-note l">${esc([title, d.library || library].filter(Boolean).join(' · '))}</p>
      ${d.versions.map((v, i) => `${d.versions.length > 1 ? `<h3 class="gm-h">Version ${i + 1}</h3>` : ''}
        <dl class="fi-facts">${[['Resolution', v.resolution], ['Size', gb(v.size)], ['Bitrate', v.kbps ? `${(v.kbps / 1000).toFixed(1)} Mbps` : ''], ['Length', mins(v.ms)], ['Container', v.container.toUpperCase()]].filter(([, x]) => x).map(([k, x]) => `<div><dt>${k}</dt><dd>${esc(x)}</dd></div>`).join('')}</dl>
        ${v.parts.map((p) => `<p class="fi-path">${esc(p.path)}</p>${tracks('Video', p.video)}${tracks('Audio', p.audio, true)}${tracks('Subtitles', p.subs)}`).join('')}`).join('') || '<div class="m-empty">Plex lists no file for this title.</div>'}
      <div class="gm-foot"><button type="button" class="m-act-btn" data-fi-fix>Wrong movie? Fix Match</button></div>`;
  };
  body.addEventListener('click', (e) => {
    if (e.target.closest('[data-fi-fix]')) { ctx.haptic(6); onFix(); return; }
    if (e.target.closest('[data-fi-retry]')) load();
  });
  load();
}

// ---------- Fix Match ----------
// onDone runs once Plex shows the new title.
export function openFixMatchSheet({ rk, title, year, ctx, onDone }) {
  const sheet = ctx.openSheet({ title: 'Fix Match', stack: true, full: true, html: `<p class="gm-note l">Plex has this as <b>${esc(title)}${year ? ` (${esc(year)})` : ''}</b>. Pick what it really is.</p>
    <form class="fm-form" data-fm-form><input type="search" class="ls-input" value="${esc(title)}" aria-label="Title" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search" data-fm-t><input type="text" class="ls-input fm-year" inputmode="numeric" maxlength="4" placeholder="Year" aria-label="Year" autocomplete="off" data-fm-y><button type="submit" class="m-act-btn">Search</button></form>
    <div data-fm-out></div>` });
  const { body } = sheet;
  const $ = (a) => body.querySelector(`[data-fm-${a}]`);
  const out = $('out');
  let asked = 0;
  let list = [];
  let busy = false;
  const search = async () => {
    const mine = ++asked;
    const t = $('t').value.trim();
    const y = $('y').value.trim();
    if (!t) return;
    out.innerHTML = '<div class="gm-wait"><div class="lpb-spin lg"></div></div>';
    const d = await getJ(`${API}/match/${rk}?${new URLSearchParams({ title: t, ...(/^\d{4}$/.test(y) ? { year: y } : {}) })}`).catch(() => null);
    if (mine !== asked || !out.isConnected) return;
    if (!d || !Array.isArray(d.results)) { out.innerHTML = '<div class="m-empty">Plex couldn’t search right now. Try again.</div>'; return; }
    list = d.results;
    out.innerHTML = list.length ? `<div class="lp-list">${list.map((r, i) => `<div class="lp-row"><div class="lp-row-main"><button type="button" class="lp-row-open" ${r.current ? 'disabled' : `data-fm-pick="${i}"`}><span class="lp-art">${r.poster ? `<img src="${esc(r.poster)}" alt="" loading="lazy">` : ''}</span><span class="lp-tx"><b>${esc(r.name)}</b><small>${esc(r.year || '')}</small>${r.current ? '<em class="cal-st downloaded">Current match</em>' : ''}</span></button></div></div>`).join('')}</div>`
      : '<div class="m-empty">Plex found nothing by that name.</div>';
  };
  $('form').addEventListener('submit', (e) => { e.preventDefault(); if (busy) return; $('t').blur(); $('y').blur(); search(); });
  out.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fm-pick]');
    if (!b || busy) return;
    ctx.haptic(6);
    const pick = list[Number(b.dataset.fmPick)];
    const ask = ctx.openSheet({ title: 'Change this match?', stack: true, html: `<p class="gm-note l"><b>${esc(title)}</b> becomes <b>${esc(pick.name)}${pick.year ? ` (${esc(pick.year)})` : ''}</b> in Plex. The file isn’t touched.</p>
      <div class="gm-foot"><button type="button" class="m-act-btn" data-no>Cancel</button><button type="button" class="m-act-btn on" data-yes>Change Match</button></div>` });
    ask.body.querySelector('[data-no]').addEventListener('click', () => ctx.closeSheet());
    ask.body.querySelector('[data-yes]').addEventListener('click', async () => {
      ctx.haptic(10);
      ctx.closeSheet();
      busy = true;
      out.innerHTML = '<div class="gm-wait"><div class="lpb-spin lg"></div></div><div class="m-empty">Plex is updating the title. This can take half a minute.</div>';
      const r = await postJ(`${API}/match`, { rk: String(rk), id: pick.id }).catch(() => null);
      busy = false;
      if (r && r.ok) { ctx.toast(`Now matched to ${pick.name}`); onDone(body.isConnected); return; }
      ctx.toast((r && r.error) || 'Couldn’t change the match');
      if (out.isConnected) search();
    });
  });
  search();
}

// ---------- Holding a card on Home ----------
const HOLD_MS = 450;
const SLOP = 10;
// A hold on an element matching sel runs onHold(el) and its tap doesn't also open the card.
export function wireHold(root, sel, onHold) {
  let timer = 0;
  let from = null;
  const stop = () => { clearTimeout(timer); timer = 0; };
  const eat = (e) => { e.preventDefault(); e.stopPropagation(); };
  const fire = (el) => {
    stop();
    document.addEventListener('click', eat, true);
    const free = () => { ['pointerup', 'pointercancel'].forEach((t) => window.removeEventListener(t, free, true)); setTimeout(() => document.removeEventListener('click', eat, true), 80); };
    ['pointerup', 'pointercancel'].forEach((t) => window.addEventListener(t, free, true));
    onHold(el);
  };
  root.addEventListener('pointerdown', (e) => {
    stop();
    const el = e.target.closest(sel);
    if (!el || !e.isPrimary || e.button) return;
    from = [e.clientX, e.clientY];
    timer = setTimeout(() => { if (el.isConnected) fire(el); }, HOLD_MS);
  }, { passive: true });
  root.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > SLOP) stop(); }, { passive: true });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => root.addEventListener(t, stop, { passive: true }));
  root.addEventListener('contextmenu', (e) => { if (e.target.closest(sel)) e.preventDefault(); });
}
