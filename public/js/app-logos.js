// v2.9.195: app logos for the Home room-tile playing line. Maps a Home Assistant app_name / app_id to an app key; custom logos
// come from /api/app-logos (files in data/app-logos). With no custom logo, a neutral built-in play glyph in a rounded square.

export const SEED_APPS = [
  ['plex', 'Plex'], ['plezy', 'Plezy'], ['youtube', 'YouTube'], ['kodi', 'Kodi'], ['tiviglass', 'TiviGlass'], ['vlc', 'VLC'],
  ['netflix', 'Netflix'], ['disney_plus', 'Disney+'], ['hulu', 'Hulu'], ['prime_video', 'Prime Video'], ['max', 'Max'],
  ['youtube_tv', 'YouTube TV'], ['spotify', 'Spotify'],
];

// Known ids and names -> key. Order matters: YouTube TV before YouTube.
const KNOWN = [
  ['youtube_tv', /^(youtube tv|youtubetv|com\.google\.android\.youtube\.tvunplugged|com\.google\.android\.apps\.youtube\.unplugged)$/i],
  ['youtube', /^(youtube|com\.google\.android\.youtube(\.tv)?|2c6a6e3d)$/i],
  ['plezy', /^(plezy|com\.edde746\.plezy)$/i],
  ['plex', /^(plex|com\.plexapp\..*|.*\bplex\b.*)$/i],
  ['kodi', /^(kodi|org\.xbmc\.kodi)$/i],
  ['tiviglass', /^(tivi[ -]?glass|com\.tiviglass\.iptv)$/i],
  ['vlc', /^(vlc|org\.videolan\.vlc)$/i],
  ['netflix', /^(netflix|com\.netflix\..*)$/i],
  ['disney_plus', /^(disney\s*\+|disney\s*plus|com\.disney\.disneyplus.*)$/i],
  ['hulu', /^(hulu|com\.hulu\..*)$/i],
  ['prime_video', /^(prime video|amazon prime video|amazon video|com\.amazon\.amazonvideo.*)$/i],
  ['max', /^(max|hbo max|com\.(wbd\.stream|hbo\.hbonow|hbo\.max).*)$/i],
  ['spotify', /^(spotify|com\.spotify\..*)$/i],
];

export const slugKey = (s) => String(s || '').toLowerCase().replace(/\+/g, '_plus').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);

// -> app key ('' when there is nothing to map)
export function appKeyFor(...names) {
  for (const n of names) {
    const v = typeof n === 'string' ? n.trim() : '';
    if (!v) continue;
    for (const [key, re] of KNOWN) if (re.test(v)) return key;
  }
  for (const n of names) {
    const v = typeof n === 'string' ? n.trim() : '';
    if (v && !/^[a-z0-9_]+(\.[a-z0-9_]+)+$/i.test(v)) { const k = slugKey(v); if (k) return k; }
  }
  return '';
}

let custom = {};
// -> true when the set of custom logos changed
export function setAppLogos(map) {
  const next = map && typeof map === 'object' ? map : {};
  const changed = JSON.stringify(next) !== JSON.stringify(custom);
  custom = next;
  return changed;
}
export const appLogos = () => custom;
export function customLogoUrl(key) {
  const c = key && custom[key];
  return c && /^[a-z0-9_]{1,40}$/.test(key) && /^(png|jpg|webp)$/.test(c.ext) ? `/api/app-logos/${key}.${c.ext}?v=${encodeURIComponent(c.v || '')}` : '';
}

// Neutral fallback: a rounded square with a play triangle.
export const FALLBACK_LOGO = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1" y="1" width="22" height="22" rx="6" fill="rgba(255,255,255,0.16)"/><path d="M9.5 7.4v9.2l7.4-4.6z" fill="rgba(255,255,255,0.92)"/></svg>';

export function logoHtml(key, cls = 'pl-logo') {
  const url = customLogoUrl(key);
  return url ? `<span class="${cls}"><img src="${url}" alt="" draggable="false"></span>` : `<span class="${cls} fallback">${FALLBACK_LOGO}</span>`;
}
