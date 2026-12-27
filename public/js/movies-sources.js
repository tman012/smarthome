// v2.9.243: Sources for a movie that isn't in the library, the way Luma's Sources panel does it: Luma's trackers searched through
// this server (GET /api/luma/sources), grouped by resolution, then type (Remux, Blu-ray, WEB-DL), then the releases with a recommended
// one first; a tap asks "Download?" and the grab goes to Luma (POST /api/luma/grab { sid, id }, Luma's /api/downloads/add). The
// releases' links stay on the server: the page only ever names one by the list id it was given.
const API = '/api/luma';
const gb = (b) => (b ? `${(b / 1073741824).toFixed(2)} GB` : '—');
const TYPES = ['REMUX', 'BLURAY', 'WEB-DL', 'Other'];
const resLabel = (r) => (/2160|4k|uhd/i.test(r || '') ? '4K' : !r || /unknown/i.test(r) ? 'Other' : r);
const typeLabel = (t) => (t === 'REMUX' ? 'Remux' : t === 'BLURAY' ? 'Blu-ray' : t || 'Other');
const nSources = (n) => `${n} ${n === 1 ? 'source' : 'sources'}`;
const resVal = (r) => { const m = String(r || '').match(/(\d{3,4})p/i); return /2160|4k|uhd/i.test(r || '') ? 2160 : m ? Number(m[1]) : -1; };
const seedFmt = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
// the recommendation Luma's Sources uses: IPTorrents first, then (below 4K) a plain 720p/1080p WEB-DL or Blu-ray over x265, then seeders
const isIpt = (x) => /(^|[^A-Z0-9])(IPT|IPTORRENTS)($|[^A-Z0-9])/i.test(x.indexer || '');
const is4k = (x) => /2160|4k|uhd/i.test(x.res || '');
const isX265 = (x) => /x\.?\s?265|h\.?\s?265|hevc/i.test(x.title);
const isStd = (x) => (x.res === '720p' || x.res === '1080p') && x.type !== 'REMUX' && !/\bREMUX\b/i.test(x.title)
  && (x.type === 'WEB-DL' || x.type === 'BLURAY' || /\b(?:WEB[ -]?DL|WEBDL|WEB[ -]?RIP|WEBRIP|BLU[ -]?RAY|BLURAY)\b/i.test(x.title)) && !isX265(x);
const rank = (a, b) => (Number(isIpt(b)) - Number(isIpt(a)))
  || (!is4k(a) && !is4k(b) ? (Number(isStd(b)) - Number(isStd(a))) || (Number(isX265(a)) - Number(isX265(b))) : 0)
  || (b.seeders - a.seeders);
const best = (l) => l.filter((x) => x.grab && !x.rejected).reduce((m, x) => (!m || rank(x, m) < 0 ? x : m), null) || l[0];

function groups(list) {
  const g = new Map();
  for (const x of list) { const r = x.res || 'Unknown'; if (!g.has(r)) g.set(r, new Map()); const t = g.get(r); const k = x.type || 'Other'; if (!t.has(k)) t.set(k, []); t.get(k).push(x); }
  return [...g.keys()].sort((a, b) => resVal(b) - resVal(a)).map((res) => {
    const t = g.get(res);
    const types = [...t.keys()].sort((a, b) => (TYPES.indexOf(a) + 1 || 99) - (TYPES.indexOf(b) + 1 || 99))
      .map((type) => ({ type, items: t.get(type).sort((a, b) => b.seeders - a.seeders) }));
    return { res, n: types.reduce((s, x) => s + x.items.length, 0), types };
  });
}

// host: the page element the pop-up goes in; ctx: { esc, ic, toast, art } (art: the movie's backdrop, sized)
// opts.season: a show's season (its season packs, grabbed through Luma's TV)
export function openSources(host, m, ctx, opts = {}) {
  const { esc, ic, toast } = ctx;
  const season = Number.isInteger(opts.season) ? opts.season : 0;
  const st = { list: [], sid: '', lvl: 'res', res: null, type: null, pick: null, seq: 0 };
  const head = season ? `${m.title} \u00b7 Season ${season}` : m.year ? `${m.title} (${m.year})` : m.title;

  // v2.9.262: a full-screen walk-through in the Where do you want to watch picker's language: the movie's backdrop, dimmed, behind
  // everything; "Choose a source" with the title under it in Cinzel capitals; three steps (resolution, quality, release) shown as a
  // path; resolution and quality as large glass tiles; the releases with the recommended one featured on the left; then a calm
  // "Download this release?" card. A round Back at the top left steps up, an X at the top right closes.
  const QUAL = (r) => (/2160|4k|uhd/i.test(r || '') ? 'Ultra HD' : /1080/.test(r || '') ? 'Full HD' : /720/.test(r || '') ? 'HD' : /480|576/.test(r || '') ? 'Standard definition' : 'Resolution not listed');
  const ABOUT = { REMUX: 'The untouched disc picture and sound. The biggest files.', BLURAY: 'Encoded from the disc. Great picture, smaller files.',
    'WEB-DL': 'From a streaming service. The smallest files.', Other: 'Releases that don’t say how they were made.' };
  const plural = (n, w) => `${seedFmt(n)} ${w}${n === 1 ? '' : 's'}`;
  const topBy = (items) => items.reduce((m2, x) => (!m2 || (x.seeders || 0) > (m2.seeders || 0) ? x : m2), null);
  const art = typeof ctx.art === 'string' && ctx.art ? ctx.art : '';
  const chips = (x) => `<span class="sx-chips"><span class="sx-chip ix">${esc(x.indexer)}</span><span class="sx-chip">${gb(x.size)}</span>`
    + `${x.age != null ? `<span class="sx-chip">${x.age} days old</span>` : ''}<span class="sx-chip seed${x.seeders ? '' : ' none'}">${plural(x.seeders || 0, 'seeder')}</span></span>`;
  const tile = (attr, label, sub, about, n, i) => `<button type="button" class="src-row sx-tile" ${attr} style="--i:${i}">`
    + `<span class="sx-tl">${esc(label)}</span><span class="sx-ts">${esc(sub)}</span>${about ? `<span class="sx-ta">${esc(about)}</span>` : ''}`
    + `<span class="sx-tf"><span>${nSources(n)}</span><i class="sx-go">${ic('chev')}</i></span></button>`;
  const relRow = (x, i) => `<button type="button" class="src-row sx-rel${x.rejected ? ' off' : ''}" data-rel="${x.id}"${x.grab ? '' : ' disabled'} style="--i:${i}">`
    + `<span class="sx-rt"><b>${esc(x.title)}</b>${chips(x)}</span><i class="sx-go">${ic('chev')}</i></button>`;
  const steps = (on, picked) => `<ol class="sx-steps">${['Resolution', 'Quality', 'Release'].map((w, i) => `<li class="${i < on ? 'done' : i === on ? 'on' : ''}">${esc(i < on && picked[i] ? picked[i] : w)}</li>`).join('')}</ol>`;
  const shell = (step, picked, body, up, cls = '') => `<div class="mv-pop src sxp" data-pop="sources" data-popwrap role="dialog" aria-modal="true" aria-label="Sources for ${esc(head)}">
    ${art ? `<div class="sx-art" style="background-image:url('${esc(art).replace(/'/g, '%27')}')"></div>` : ''}<div class="sx-shade"></div>
    <header class="sx-head"><h2 class="sx-h2">Choose a source</h2><div class="sx-name">${esc(head)}</div>${step >= 0 ? steps(step, picked) : ''}</header>
    ${up ? `<button type="button" class="sx-round sx-up" data-srcup aria-label="Back">${ic('back')}</button>` : ''}
    <button type="button" class="sx-round sx-x" data-srcx aria-label="Close">${ic('x')}</button>
    <div class="sx-body ${cls}" data-srl>${body}</div></div>`;
  const wait = (text) => `<div class="sx-wait"><i class="src-spin"></i><p>${text}</p></div>`;
  const cur = () => { const g = groups(st.list); const grp = g.find((x) => x.res === st.res); return { g, grp, tg: grp && grp.types.find((x) => x.type === st.type) }; };
  const upFrom = (lvl) => { const { g, grp } = cur(); if (lvl === 'confirm') return st.back || 'all'; if (lvl === 'all') return grp && grp.types.length > 1 ? 'type' : g.length > 1 ? 'res' : ''; if (lvl === 'type') return g.length > 1 ? 'res' : ''; return ''; };
  function html() {
    const { g, grp, tg } = cur();
    if (!st.list.length) return shell(-1, [], '<p class="sx-none">No sources found for this title.</p>', false, 'mid');
    const up = !!upFrom(st.lvl);
    if (st.lvl === 'confirm') {
      const x = st.list.find((v) => v.id === st.pick);
      return shell(2, [resLabel(x.res), typeLabel(x.type)], `<div class="sx-ok"><h3>Download this release?</h3><div class="sx-okrow"><b>${esc(x.title)}</b>${chips(x)}</div>`
        + `<p class="sx-note">Luma downloads it and adds it to your library.</p><div class="src-btns"><button type="button" class="src-btn" data-srcup>Cancel</button><button type="button" class="src-btn pri" data-grab>${ic('dl')}<span>Download</span></button></div></div>`, true, 'mid');
    }
    if (st.lvl === 'all' && tg) {
      const rec = best(tg.items);
      const rest = tg.items.filter((x) => x !== rec);
      const feat = `<button type="button" class="sx-feat${rec.rejected ? ' off' : ''}" data-rel="${rec.id}"${rec.grab ? '' : ' disabled'}><i class="sx-rec">${ic('check')}Recommended</i>`
        + `<b>${esc(rec.title)}</b>${chips(rec)}<span class="sx-featgo">Choose this one ${ic('chev')}</span></button>`;
      return shell(2, [resLabel(grp.res), typeLabel(tg.type)], `<div class="sx-rels">${feat}<div class="sx-list">${rest.length ? rest.map(relRow).join('') : '<p class="sx-none">No other releases.</p>'}</div></div>`, up);
    }
    if (st.lvl === 'type' && grp) {
      return shell(1, [resLabel(grp.res)], `<div class="sx-tiles n${grp.types.length}">${grp.types.map((t, i) => {
        const top = topBy(t.items);
        return tile(`data-seg-type="${esc(t.type)}"`, typeLabel(t.type), top ? `Most seeders: ${top.indexer}, ${seedFmt(top.seeders || 0)}` : '', ABOUT[t.type] || ABOUT.Other, t.items.length, i);
      }).join('')}</div>`, up);
    }
    return shell(0, [], `<div class="sx-tiles n${g.length}">${g.map((r, i) => tile(`data-seg-res="${esc(r.res)}"`, resLabel(r.res), QUAL(r.res), r.types.map((t) => typeLabel(t.type)).join(' · '), r.n, i)).join('')}</div>`, false);
  }
  const close = () => { st.seq++; const p = host.querySelector('[data-pop="sources"]'); if (p) p.remove(); host.removeEventListener('click', onClick, true); };
  function paint() {
    const old = host.querySelector('[data-pop="sources"]');
    host.insertAdjacentHTML('beforeend', html());
    if (old) { old.remove(); const n = host.querySelector('[data-pop="sources"]'); if (n) n.classList.add('still'); }
  }
  async function grab() {
    const id = st.pick; close();
    toast('Adding download…', 'busy');
    try {
      const r = await fetch(`${API}/grab`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sid: st.sid, id }) });
      const j = await r.json().catch(() => ({}));
      toast(j.ok ? (j.already ? 'Already downloading in Luma' : 'Download added in Luma') : (j.error || "Couldn't add download"), j.ok ? 'ok' : 'err');
    } catch { toast("Couldn't reach Luma", 'err'); }
  }
  // pick a resolution: one quality there goes straight to its releases
  const openRes = (res) => { st.res = res; const { grp } = cur(); if (grp && grp.types.length === 1) { st.type = grp.types[0].type; st.lvl = 'all'; } else { st.type = null; st.lvl = 'type'; } };
  function onClick(e) {
    const pop = host.querySelector('[data-pop="sources"]'); if (!pop || !pop.contains(e.target)) return;
    e.stopPropagation();
    const t = e.target.closest('button');
    if (!t) return;
    if (t.matches('[data-srcx]')) return close();
    if (t.matches('[data-grab]')) return grab();
    if (t.matches('[data-srcup]')) { const to = upFrom(st.lvl); if (to) st.lvl = to; if (to === 'res') { st.res = null; st.type = null; } return paint(); }
    if (t.dataset.segRes != null) { openRes(t.dataset.segRes); return paint(); }
    if (t.dataset.segType != null) { st.type = t.dataset.segType; st.lvl = 'all'; return paint(); }
    if (t.dataset.rel != null) { st.back = st.lvl; st.pick = Number(t.dataset.rel); st.lvl = 'confirm'; return paint(); }
  }
  host.addEventListener('click', onClick, true);
  host.insertAdjacentHTML('beforeend', shell(-1, [], wait('Searching Luma’s trackers…'), false, 'mid'));
  const seq = ++st.seq;
  const qs = new URLSearchParams({ tmdb: String(m.tmdb), title: m.title });
  if (season) { qs.set('type', 'tv'); qs.set('season', String(season)); } else if (m.year) qs.set('year', String(m.year));
  fetch(`${API}/sources?${qs}`, { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((r) => {
    if (seq !== st.seq || !host.querySelector('[data-pop="sources"]')) return;
    if (!r || !Array.isArray(r.releases)) { const b = host.querySelector('[data-pop="sources"] [data-srl]'); if (b) b.innerHTML = '<p class="sx-none">Luma couldn’t search its trackers. Try again in a moment.</p>'; return; }
    st.sid = r.sid; st.list = r.releases;
    const g = groups(st.list);
    if (g.length === 1) openRes(g[0].res);
    paint();
  });
  return close;
}
