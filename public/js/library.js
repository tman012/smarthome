// The rows and the Top Result card inside Music, built from server-sanitized titles. A list is rebuilt only when its
// keys change, so a repaint never replaces a row the finger is on.
import { ai } from './aicons.js';


export const KIND = { playlist: 'Playlist', album: 'Album', artist: 'Artist', track: 'Song', podcast: 'Podcast' };

const NOTE = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 17.5V6.8l9-2v10.4M9 17.5a2.5 2.5 0 1 1-2.5-2.5A2.5 2.5 0 0 1 9 17.5Zm9-2.3a2.5 2.5 0 1 1-2.5-2.5 2.5 2.5 0 0 1 2.5 2.5Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// Artwork for a tile's `.ar` box: the image when it loads, a quiet placeholder when there is no source or it fails. A broken
// image icon is never left on screen.
export const DECODE_MS = 1200;
export const FADE_MS = 300;
const seenArt = new Set();

export function paintArt(ar, src) {
  const ph = () => { ar.classList.add('ph'); ar.querySelector('img')?.remove(); if (!ar.querySelector('svg')) ar.insertAdjacentHTML('beforeend', NOTE); };
  if (!src) { ph(); return; }
  const im = document.createElement('img');
  im.alt = '';
  im.loading = 'eager';
  im.decoding = 'async';
  im.addEventListener('error', ph, { once: true });
  im.addEventListener('load', () => { if (!im.naturalWidth) ph(); else if (im.src) seenArt.add(im.src); }, { once: true });
  im.src = src;
  ar.append(im);
}

// Decode every image under `root`, for at most `capMs`. Already-decoded sources are skipped. Failures count as done.
export function decodeArt(root, capMs = DECODE_MS) {
  const imgs = [...root.querySelectorAll('img[src]')].filter((im) => im.src && !seenArt.has(im.src));
  if (!imgs.length) return Promise.resolve();
  const work = Promise.all(imgs.map((im) => {
    const done = () => { if (im.src) seenArt.add(im.src); };
    if (im.complete && im.naturalWidth) { done(); return Promise.resolve(); }
    const p = typeof im.decode === 'function'
      ? im.decode().then(done, done)
      : new Promise((res) => {
        im.addEventListener('load', () => { done(); res(); }, { once: true });
        im.addEventListener('error', () => { done(); res(); }, { once: true });
      });
    return p;
  }));
  return Promise.race([work, new Promise((r) => setTimeout(r, capMs))]);
}

// Paint into `host`, wait for visible artwork to decode (capped), then fade the whole set in (~300ms).
// `instant` skips the wait and the fade (cached reopen). A paint that does not change the list is also instant.
export async function revealList(hosts, paint, { instant = false } = {}) {
  const list = (Array.isArray(hosts) ? hosts : [hosts]).filter(Boolean);
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const skip = instant || reduced;
  const prev = list.map((h) => h.dataset.sig || '');
  if (!skip) for (const h of list) { h.classList.add('au-wait'); h.classList.remove('au-in', 'au-fx'); }
  paint();
  const same = list.every((h, i) => (h.dataset.sig || '') === prev[i] && (h.childElementCount > 0 || h.querySelector('img, b')));
  if (skip || same) {
    for (const h of list) { h.classList.remove('au-wait', 'au-fx'); h.classList.add('au-in'); }
    return;
  }
  await Promise.all(list.map((h) => decodeArt(h)));
  for (const h of list) { h.classList.remove('au-wait'); }
  for (const h of list) { void h.offsetWidth; h.classList.add('au-in', 'au-fx'); }
}

// "Song · Rema", "Album · Rema", "Playlist", "Artist". Playlists and artists carry no second part.
export function kindLine(it) {
  const k = KIND[it.kind];
  if (!k) return it.sub || '';
  return it.sub && (it.kind === 'track' || it.kind === 'album' || it.kind === 'podcast') ? `${k} · ${it.sub}` : k;
}

function cover(it, cls) {
  const ar = document.createElement('span');
  ar.className = `ar${it.kind === 'artist' ? ' round' : ''}${cls ? ` ${cls}` : ''}`;
  paintArt(ar, it.thumb);
  return ar;
}

function texts(it, line) {
  const tx = document.createElement('span');
  tx.className = 'sr-tx';
  const t = document.createElement('b');
  t.textContent = it.title;
  tx.append(t);
  if (line) {
    const k = document.createElement('em');
    k.textContent = line;
    tx.append(k);
  }
  return tx;
}

// One 64px row: the item (its own button) and the Play To button. `line` is the second text line.
const mmss = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

function row(it, line, cls = '', numbered = false) {
  const r = document.createElement('div');
  r.className = `sr${cls ? ` ${cls}` : ''}`;
  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'sr-main';
  main.dataset.item = it.key;
  main.dataset.kind = it.kind || 'track';
  if (it.album) { main.dataset.album = it.album; main.dataset.albumTitle = it.albumTitle || ''; }
  main.setAttribute('aria-label', it.title);
  if (it.owned) main.dataset.owned = '';
  if (it.collab) main.dataset.collab = '';
  if (numbered) {
    // v2.9.13: an album's own tracks: number, title, length and the dots; no art (it is the same cover on every row)
    const n = document.createElement('span'); n.className = 'trn'; n.textContent = it.num ? String(it.num) : '';
    const d = document.createElement('span'); d.className = 'trd'; d.textContent = it.dur ? mmss(it.dur) : '';
    main.append(n, texts(it, line), d);
  } else main.append(cover(it), texts(it, line));
  if ((it.kind || 'track') === 'track') { r.append(main); return r; }
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'mb';
  more.dataset.more = it.key;
  more.dataset.kind = it.kind || 'track';
  more.setAttribute('aria-label', `More: ${it.title}`);
  more.innerHTML = ai('more', 26);
  r.append(main, more);
  return r;
}

function topCard(it) {
  const c = document.createElement('div');
  c.className = 'top';
  c.dataset.top = it.key;
  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'top-main';
  main.dataset.item = it.key;
  main.dataset.kind = it.kind || 'track';
  if (it.album) { main.dataset.album = it.album; main.dataset.albumTitle = it.albumTitle || ''; }
  main.setAttribute('aria-label', it.title);
  if (it.owned) main.dataset.owned = '';
  if (it.collab) main.dataset.collab = '';
  const k = document.createElement('span');
  k.className = 'top-k';
  k.textContent = 'TOP RESULT';
  const t = document.createElement('b');
  t.textContent = it.title;
  const kind = document.createElement('em');
  kind.textContent = KIND[it.kind] || '';
  main.append(cover(it, 'big'), k, t, kind);
  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'ptb';
  play.dataset.more = it.key;
  play.dataset.kind = it.kind || 'track';
  play.setAttribute('aria-label', `Play: ${it.title}`);
  play.innerHTML = ai('play', 36);
  c.append(main, play);
  return c;
}

// The row shown in place of his playlists when Spotify needs to be connected (or connected again for the playlist scope).
function connectSection() {
  const sec = document.createElement('section');
  sec.className = 'au-grp';
  const h = document.createElement('h3');
  h.className = 'lh';
  h.textContent = 'Playlists';
  const rows = document.createElement('div');
  rows.className = 'rows';
  const r = document.createElement('div');
  r.className = 'sr sr-connect';
  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'sr-main';
  main.dataset.connectRow = '';
  const ar = document.createElement('span');
  ar.className = 'ar';
  paintArt(ar, '');
  main.append(ar, texts({ title: 'Connect Spotify' }, ''));
  r.append(main);
  rows.append(r);
  sec.append(h, rows);
  return sec;
}

// spec: { top?: item, sections: [{ title?, items }] }. Each item: { key, title, kind?, sub?, thumb? }.
export function paintResults(host, { top = null, sections = [], connect = false }) {
  const sig = `${connect ? 'c' : ''}|${top ? top.key : ''}|${sections.map((s) => `${s.title || ''}:${s.layout || ''}:${s.action && s.action.id || ''}:${s.items.map((i) => i.key).join()}`).join('|')}`;
  if (host.dataset.sig === sig) return;
  host.dataset.sig = sig;
  host.classList.toggle('has-top', !!top);
  const list = document.createElement('div');
  list.className = 'list';
  if (connect) list.append(connectSection());
  for (const s of sections) {
    const sec = document.createElement('section');
    sec.className = `au-grp ly-${s.layout || 'rows'}`;
    if (s.title) {
      const h = document.createElement('h3');
      h.className = 'lh';
      h.textContent = s.title;
      const head = document.createElement('div');
      head.className = 'lh-row';
      head.append(h);
      if (s.action && s.action.id && s.action.label) {
        const act = document.createElement('button');
        act.type = 'button';
        act.className = 'lh-act';
        act.dataset.libAct = s.action.id;
        if (s.action.icon) { act.classList.add('ic'); act.setAttribute('aria-label', s.action.label); act.innerHTML = ai(s.action.icon, 28); } else act.textContent = s.action.label;
        head.append(act);
      }
      sec.append(head);
    }
    const rows = document.createElement('div');
    rows.className = 'rows';
    for (const it of s.items) rows.append(row(it, kindLine(it)));
    sec.append(rows);
    list.append(sec);
  }
  host.replaceChildren(...(top ? [topCard(top)] : []), list);
}

// The inside of an album, playlist or artist: tracks as rows (artist on the second line), and an artist's albums as the same
// rows the results use. Rebuilt only when the keys change.
export function paintDetail(host, groups, parentKind = '') {
  const sig = `${parentKind}|` + groups.map((g) => `${g.kind}:${g.items.map((i) => i.key).join()}`).join('|');
  if (host.dataset.sig === sig) return;
  host.dataset.sig = sig;
  const frag = document.createDocumentFragment();
  for (const g of groups) {
    const sec = document.createElement('section');
    sec.className = `au-grp ly-${g.kind === 'track' ? 'rows' : 'grid'}`;
    if (groups.length > 1) {
      const h = document.createElement('h3');
      h.className = 'lh';
      h.textContent = g.title;
      sec.append(h);
    }
    const rows = document.createElement('div');
    rows.className = 'rows';
    for (const it of g.items) {
      const track = g.kind === 'track';
      const numbered = track && parentKind === 'album';
      rows.append(row({ ...it, kind: it.kind || (track ? 'track' : g.kind) }, track ? it.sub || '' : kindLine({ ...it, kind: it.kind || g.kind }), numbered ? 'dt-row trk' : 'dt-row', numbered));
    }
    sec.append(rows);
    frag.append(sec);
  }
  host.replaceChildren(frag);
}
