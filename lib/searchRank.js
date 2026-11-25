'use strict';
// v2.9.10: title search ranking shared by the Media search. Every title (in the library or not) is ranked together:
// how well its title matches the query first (exact, starts with, contains the phrase, has every word, a partial
// last word), then how popular it is. Loose matches (no fit with the query) are dropped when real matches exist.

const STOP = new Set(['the', 'a', 'an', 'of', 'and']);

function norm(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/['\u2018\u2019]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
const bare = (s) => s.replace(/^(the|a|an) /, '');

// 0 exact, 1 starts with the query, 2 contains the query as words, 3 every word (the last may be partial), 4 loose
function matchTier(query, title) {
  const q = norm(query); const t = norm(title);
  if (!q || !t) return 4;
  const bq = bare(q); const bt = bare(t);
  if (t === q || (bq && bt === bq)) return 0;
  if (t.startsWith(`${q} `) || (bq && bt.startsWith(`${bq} `))) return 1;
  const pad = ` ${t} `;
  if (pad.includes(` ${q} `) || (bq && pad.includes(` ${bq} `))) return 2;
  const tw = t.split(' '); const tset = new Set(tw);
  let qw = q.split(' '); const content = qw.filter((w) => !STOP.has(w)); if (content.length) qw = content;
  if (qw.every((w) => tset.has(w))) return 3;
  const last = qw[qw.length - 1]; const head = qw.slice(0, -1);
  if (head.every((w) => tset.has(w)) && tw.some((w) => w.startsWith(last))) return 3;
  return 4;
}

// items: { title, alt (another title, e.g. TMDb's for a library title), owned, votes, popularity, rank } -> the same items, best first; loose ones dropped when any fit
function rankTitles(query, items) {
  const list = items.map((x, i) => ({ x, i, tier: Math.min(matchTier(query, x.title), x.alt ? matchTier(query, x.alt) : 4) }));
  const strong = list.some((r) => r.tier < 4);
  const kept = strong ? list.filter((r) => r.tier < 4) : list;
  kept.sort((a, b) => a.tier - b.tier
    || (strong ? ((b.x.votes || 0) - (a.x.votes || 0) || (b.x.popularity || 0) - (a.x.popularity || 0)) : 0)
    || (a.x.rank ?? 1e9) - (b.x.rank ?? 1e9)
    || Number(!!b.x.owned) - Number(!!a.x.owned)
    || a.i - b.i);
  return kept.map((r) => r.x);
}

module.exports = { norm, matchTier, rankTitles };
