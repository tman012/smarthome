// Popup code is loaded when it is first needed, and fetched in idle time after the first paint so the first tap opens as fast as
// the later ones. Home itself (tiles, cameras, header, sidebar) is all that loads before the first paint.
const loaders = {
  sheets: () => import('./sheets.js'),
  nest: () => import('./nest.js'),
  lists: () => import('./lists.js'),
  security: () => import('./security.js'),
  audio: () => import('./audio.js'),
  musicland: () => import('./music-landing.js'),
  nowplaying: () => import('./nowplaying.js'),
  moviepl: () => import('./moviepl.js'),
  livetv: () => import('./livetv.js'),
  media: () => import('./media.js'),
  video: () => import('./video.js'),
  alllights: () => import('./alllights.js'),
  lightshub: () => import('./lightshub.js'),
  roomtv: () => import('./roomtv.js'),
};
const loaded = new Map();

export function load(name) {
  let p = loaded.get(name);
  if (!p) {
    p = loaders[name]();
    p.catch(() => {
      loaded.delete(name);
      // A module of an older build is gone after a deploy: start over on the new one.
      const b = document.documentElement.dataset.build;
      if (b) fetch('/api/health', { cache: 'no-store', credentials: 'same-origin' }).then((r) => r.json()).then((j) => { if (j && j.build && j.build !== b) location.reload(); }).catch(() => {});
    });
    loaded.set(name, p);
  }
  return p;
}

const idle = (fn) => (window.requestIdleCallback ? window.requestIdleCallback(fn, { timeout: 4000 }) : setTimeout(fn, 1500));

// Starts three seconds after the page has loaded, then takes one module per idle slot.
export function prefetchPopups(order = ['lists', 'sheets', 'nest', 'security', 'audio', 'nowplaying', 'video', 'livetv', 'media', 'alllights']) {
  const next = order.slice();
  const step = () => {
    const name = next.shift();
    if (!name) return;
    load(name).catch(() => {}).then(() => idle(step));
  };
  setTimeout(() => idle(step), 3000);
}
