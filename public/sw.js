'use strict';
// Caches the app shell, and (v2.9.246) the room photos and room asset pictures, whose URLs carry their version (?v=) so a copy never goes
// stale: those are answered from the cache first, so opening a room is instant. Other API, SSE, camera and media responses are never touched.
const VERSION = 'smarthome-shell-v394';
const SHELL = [
  '/', '/index.html', '/mobile', '/manifest.webmanifest', '/manifest-mobile.webmanifest', '/css/app-bg.css', '/css/app.css', '/css/camctl.css', '/css/mobile.css', '/js/camctl.js',
  '/js/mobile/app.js', '/js/mobile/icons.js', '/js/mobile/home.js', '/js/mobile/game-card.js', '/js/mobile/rails.js', '/js/mobile/smarthome.js', '/js/mobile/rooms.js', '/js/mobile/tv-setup.js', '/js/mobile/media.js', '/js/mobile/get-media.js', '/js/mobile/luma-pages.js', '/js/mobile/discover.js', '/js/mobile/title-tools.js', '/js/mobile/push.js', '/js/mobile/remind.js', '/js/mobile/printer.js', '/js/mobile/cameras.js', '/js/mobile/p1s.js', '/js/mobile/luma-sheet.js', '/js/mobile/voice.js', '/js/mobile/daily.js',
  '/js/app.js', '/js/idle.js',
  '/js/idle-cards.js', '/js/store.js', '/js/actions.js', '/js/layout.js', '/js/wx.js', '/js/forecast.js', '/js/avail.js', '/js/games.js', '/js/header.js', '/js/cameras.js', '/js/camstream.js', '/js/sidebar.js', '/js/sheet.js', '/js/sheets.js', '/js/nest.js', '/js/dial.js', '/js/controls.js', '/js/levels.js', '/js/rooms.js', '/js/alllights-model.js', '/js/alllights.js',
  '/js/lightshub.js', '/js/tvs.js', '/js/tvremote.js', '/js/roomtv.js', '/js/roomstyle.js', '/js/home.js', '/js/paddle.js', '/js/mode.js', '/js/summary.js', '/js/lists.js', '/js/security.js', '/js/music.js', '/js/art.js', '/js/playing.js', '/js/nowplaying.js',
  '/js/notifications.js', '/js/remind.js', '/js/moviepl.js', '/js/nowkit.js', '/js/playto.js', '/js/volstep.js', '/js/aicons.js', '/js/livetv.js', '/js/roompick.js', '/js/printer.js', '/js/weather-screen.js', '/js/weather-model.js', '/js/sky.js', '/js/weather-backgrounds.js', '/js/vendor/hls.min.js', '/js/media.js', '/js/video.js', '/js/camstill.js', '/js/sports.js',
  '/js/icons.js', '/js/util.js', '/js/press.js', '/js/swipe.js', '/js/lazy.js', '/js/standalone.js', '/js/xmas.js', '/js/xmas-model.js', '/js/wallpaper.js', '/js/app-background.js', '/js/app-logos.js', '/js/theme.js',
  '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png',
  '/fonts/MSR.woff2', '/fonts/AmazonEmber-Light.woff2', '/fonts/AmazonEmber-Regular.woff2', '/fonts/AmazonEmber-Medium.woff2', '/fonts/AmazonEmber-SemiBold.woff2', '/fonts/AmazonEmber-Bold.woff2', '/fonts/AmazonEmber-Italic.woff2', '/fonts/AmazonEmber-SemiBoldItalic.woff2', '/fonts/AmazonEmber-BoldItalic.woff2', '/fonts/AmazonEmberDisplay-Light.woff2', '/fonts/Cinzel-Regular.woff2',
  '/css/control-panel.css', '/css/music.css', '/css/idle-stack.css', '/css/movies.css', '/js/movies.js', '/js/movies-send.js', '/js/media-landing.js', '/css/media-landing.css', '/js/sports.js', '/js/sports-data.js', '/js/sports-player.js', '/css/sports.css', '/css/movies-details-ref.css', '/js/movies-details-ref.js', '/css/movies-trailer.css', '/js/movies-trailer.js', '/js/movies-sources.js', '/css/media-hub.css', '/js/mediahub.js', '/css/xmas-wheel.css', '/js/xmas-wheel.js', '/css/calendar.css', '/js/calendar.js', '/js/tvshows.js', '/js/luma-pages.js',
  '/js/control-panel.js', '/js/room-rows.js', '/js/room-media.js', '/js/panel-prefs.js', '/js/fully-hooks.js', '/js/room-photos.js', '/css/assist.css', '/js/assist.js', '/js/assist-orb.js', '/js/assist-worklet.js',
  '/img/wallpaper-blur.jpg',
  '/img/weather/current-sky-bg.jpg',
  '/img/weather/clear-day.png', '/img/weather/clear-night.png',
  '/img/weather/cloudy.png', '/img/weather/cloudy-night.png',
  '/img/weather/partly-cloudy-day.png', '/img/weather/partly-cloudy-night.png',
  '/img/weather/rain.png', '/img/weather/rainy-night.png', '/img/weather/pouring.png',
  '/img/weather/snow.png', '/img/weather/snowy-rainy.png',
  '/img/weather/thunderstorm.png', '/img/weather/fog.png', '/img/weather/wind.png',
  '/img/rooms/basement.jpg', '/img/rooms/family-room.jpg', '/img/rooms/foyer.jpg',
  '/img/rooms/kids-bedroom.jpg', '/img/rooms/kitchen.jpg', '/img/rooms/living-room.jpg',
  '/img/rooms/master-bedroom.jpg', '/img/rooms/nursery.jpg', '/img/rooms/office.jpg',
  '/img/media/music.jpg', '/img/media/movies.jpg', '/img/media/shows.jpg', '/img/media/livetv.jpg', '/img/media/sports.jpg',
  '/img/more/tvs.jpg', '/img/more/printer.jpg', '/img/more/rooms.jpg', '/img/more/christmas.jpg', '/img/more/weather.jpg',
  '/img/sky/clear-day-sm.jpg', '/img/sky/clear-night-sm.jpg', '/img/sky/partly-day-sm.jpg', '/img/sky/partly-night-sm.jpg', '/img/sky/cloudy-day-sm.jpg', '/img/sky/cloudy-night-sm.jpg', '/img/sky/rain-day-sm.jpg', '/img/sky/rain-night-sm.jpg', '/img/sky/snow-day-sm.jpg', '/img/sky/snow-night-sm.jpg', '/img/sky/storm-day-sm.jpg', '/img/sky/storm-night-sm.jpg', '/img/sky/fog-day-sm.jpg', '/img/sky/fog-night-sm.jpg',
];
// v2.9.11: the page loads its CSS and modules from /v/<build>/ (the build comes in on the registration URL, ?b=).
const BUILD = (() => { try { return new URL(self.location.href).searchParams.get('b') || ''; } catch { return ''; } })();
const VER = (u) => BUILD && /^\/(css\/[a-z0-9-]+\.css|js\/(?!vendor\/|standalone\.js)(?:mobile\/)?[^/]+\.js)$/.test(u) ? `/v/${BUILD}${u}` : u;
for (let i = 0; i < SHELL.length; i++) SHELL[i] = VER(SHELL[i]);
const isShell = (url) => SHELL.includes(url.pathname);
const isIndex = (pathname) => pathname === '/' || pathname === '/index.html' || pathname === '/mobile' || pathname === '/mobile.html';
const ART = 'smarthome-art-v1'; // kept across app versions
const isArt = (url) => /^\/api\/(room-assets\/[a-z0-9]{6,24}-(on|off)|room-images\/[a-z0-9_]{1,60}\.jpg)$/.test(url.pathname) && url.searchParams.has('v');
async function artFirst(req) {
  const cache = await caches.open(ART);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.status === 200) {
    cache.put(req, res.clone()).then(async () => { // keep it to the newest 200 or so
      const keys = await cache.keys(); for (const k of keys.slice(0, Math.max(0, keys.length - 200))) await cache.delete(k);
    }).catch(() => {});
  }
  return res;
}

// The server writes the current day or night mode into the page it serves. The cached copy must not keep it.
async function forCache(res, pathname) {
  if (!isIndex(pathname)) return res;
  const html = (await res.clone().text()).replace(/ data-mode="[a-z]*"/, '');
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  headers.delete('etag');
  return new Response(html, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await Promise.all(SHELL.map(async (u) => {
      try { const res = await fetch(u, { cache: 'reload' }); if (res.ok && !res.redirected) await cache.put(u, await forCache(res, u)); } catch { /* offline install: skip */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION && k !== ART && k !== LINKS) await caches.delete(k);
    await self.clients.claim();
  })());
});

// v2.9.275: Luma's notifications, on a phone that signed up in the phone app (push.js). The tablet never signs up.
const LINKS = 'smarthome-link-v1'; // the notification that was tapped, until the page takes it
function pushLink(d) { // Luma's link (/?modal=tv&tmdb=1399&season=2) as the phone app opens it
  try {
    const q = new URL(d.url || '/', self.location.origin).searchParams;
    if (/^(movie|tv)$/.test(q.get('modal')) && /^\d{1,9}$/.test(q.get('tmdb'))) return { kind: q.get('modal') === 'tv' ? 'show' : 'movie', tmdb: q.get('tmdb') };
  } catch { /* no link */ }
  return /^import-failed/.test(d.tag || '') ? { page: 'activity' } : {};
}
self.addEventListener('push', (event) => {
  let d = {};
  try { d = (event.data && event.data.json()) || {}; } catch { /* shown without its text */ }
  event.waitUntil(self.registration.showNotification(d.title || 'SmartHome', {
    body: d.body || '', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: d.tag || 'luma', renotify: true, data: pushLink(d),
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    try { await (await caches.open(LINKS)).put('/link', new Response(JSON.stringify({ ...event.notification.data, at: Date.now() }))); } catch { /* it opens on Home */ }
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((c) => new URL(c.url).pathname.startsWith('/mobile'));
    if (!open) { await self.clients.openWindow('/mobile'); return; }
    const heard = new Promise((ok) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => ok(true);
      open.postMessage({ type: 'push-tap' }, [ch.port2]);
      setTimeout(() => ok(false), 1500);
    });
    await open.focus().catch(() => {});
    if (!await heard) await self.clients.openWindow('/mobile').catch(() => {}); // asleep, or an older page
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (isArt(url)) { event.respondWith(artFirst(req).catch(() => fetch(req))); return; }
  if (url.pathname.startsWith('/api/')) return;
  // Game Day (Sports) and TV Guide (Live TV) run in same-origin frames (/gd/, /tvg/) and keep their own caching. Never intercept them.
  if (url.pathname === '/gd' || url.pathname.startsWith('/gd/')) return;
  if (url.pathname === '/tvg' || url.pathname.startsWith('/tvg/')) return;
  // /settings is a desktop page, not the kiosk shell. Never intercept it (and never fall back to cached Home).
  if (url.pathname === '/settings' || url.pathname === '/settings.html') return;
  const nav = req.mode === 'navigate';
  if (!nav && !isShell(url)) return;
  event.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && !res.redirected && isShell(url)) { const copy = res.clone(); forCache(copy, url.pathname).then((c) => caches.open(VERSION).then((cache) => cache.put(url.pathname, c))).catch(() => {}); }
      return res;
    } catch (e) {
      const fallback = nav ? (url.pathname.startsWith('/mobile') ? '/mobile' : '/') : url.pathname;
      const hit = await caches.match(fallback);
      if (hit) return hit;
      throw e;
    }
  })());
});
