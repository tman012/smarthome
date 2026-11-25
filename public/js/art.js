// Artwork that changes without a flash: two stacked images, the next one loads and decodes off screen, then fades in over the
// current one. Nothing is replaced or re-added, so a track change never blinks.
const setHidden = (node, hidden) => { if (node.hidden !== hidden) node.hidden = hidden; };

// Artwork is fetched and decoded off screen, two at a time, and once per address however many views show it.
const MAX_DECODES = 2;
const jobs = new Map();
const waiting = [];
let running = 0;

function pump() {
  while (running < MAX_DECODES && waiting.length) {
    const { url, resolve, reject } = waiting.shift();
    running += 1;
    const probe = new Image();
    probe.decoding = 'async';
    probe.src = url;
    probe.decode().then(resolve, reject).then(() => { running -= 1; pump(); });
  }
}

function ready(url) {
  let p = jobs.get(url);
  if (!p) {
    p = new Promise((resolve, reject) => { waiting.push({ url, resolve, reject }); pump(); });
    p.catch(() => jobs.delete(url));
    jobs.set(url, p);
    if (jobs.size > 24) jobs.delete(jobs.keys().next().value);
  }
  return p;
}

// onShow(img) runs when a new picture is on screen; onClear() when the art goes away.
export function mountArt(root, { hideEmpty = true, onShow = null, onClear = null } = {}) {
  const [first, second] = root.querySelectorAll('img');
  let front = first; let back = second; let url = ''; let seq = 0;
  return {
    set(next) {
      if (next === url) return;
      url = next;
      const mine = ++seq;
      if (!next) {
        if (hideEmpty) setHidden(root, true);
        else { front.classList.remove('show'); back.classList.remove('show'); }
        if (onClear) onClear();
        return;
      }
      ready(next).then(() => {
        if (mine !== seq) return null;
        back.src = next;
        return back.decode().catch(() => null).then(() => {
          if (mine !== seq) return;
          back.classList.add('show');
          front.classList.remove('show');
          [front, back] = [back, front];
          setHidden(root, false);
          if (onShow) onShow(front, next);
        });
      }).catch(() => { /* keep the picture on screen */ });
    },
  };
}

export const artHtml = '<img alt="" decoding="async"><img alt="" decoding="async">';
