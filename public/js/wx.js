// Shared weather conditions: Home Assistant states to a short American English label and a
// colored Alexa/Apple-style icon (inline SVG) used on the outdoor chip and the Home forecast cards.
export const WEATHER_LABEL = {
  'clear-night': 'Clear', cloudy: 'Cloudy', exceptional: 'Exceptional', fog: 'Foggy', hail: 'Hail', lightning: 'Thunderstorms',
  'lightning-rainy': 'Thunderstorms', partlycloudy: 'Partly Cloudy', pouring: 'Heavy Rain', rainy: 'Rain', snowy: 'Snow',
  'snowy-rainy': 'Wintry Mix', sunny: 'Sunny', windy: 'Windy', 'windy-variant': 'Windy',
};
export const WEATHER_ICON = {
  'clear-night': 'bedtime', cloudy: 'cloud', exceptional: 'warning', fog: 'foggy', hail: 'weather_hail', lightning: 'thunderstorm',
  'lightning-rainy': 'thunderstorm', partlycloudy: 'partly_cloudy_day', pouring: 'rainy_heavy', rainy: 'rainy', snowy: 'weather_snowy',
  'snowy-rainy': 'weather_mix', sunny: 'sunny', windy: 'air', 'windy-variant': 'air',
};

// Is the sun down at time t (ms)? Uses sun.sun's next_rising / next_setting (the next two events; the day repeats every 24 hours).
// Returns null when those are missing so the caller can fall back to the sun's state or the hour.
export function nightFromSun(t, attrs) {
  const DAY = 86400000;
  const r = attrs && typeof attrs.next_rising === 'string' ? Date.parse(attrs.next_rising) : NaN;
  const s = attrs && typeof attrs.next_setting === 'string' ? Date.parse(attrs.next_setting) : NaN;
  if (!Number.isFinite(r) || !Number.isFinite(s) || !Number.isFinite(t)) return null;
  const rr = (((t - r) % DAY) + DAY) % DAY;
  const len = (((s - r) % DAY) + DAY) % DAY;
  return rr >= len;
}

export function isNightAt(date, sunDown) {
  if (sunDown === true) return true;
  if (sunDown === false) return false;
  const h = (date instanceof Date ? date : new Date(date)).getHours();
  return h < 6 || h >= 19;
}

export function weatherIcon(condition, night) {
  let ic = WEATHER_ICON[condition] || 'partly_cloudy_day';
  if (night) {
    if (condition === 'sunny' || condition === 'clear-night') ic = 'bedtime';
    else if (condition === 'partlycloudy') ic = 'partly_cloudy_night';
  }
  return ic;
}

export const deg = (v) => {
  if (v == null || Number.isNaN(Number(v))) return '';
  return `${Math.round(Number(v))}°`;
};

const SUN = '#F6C445';
const MOON = '#F5D76E';
const CLOUD = '#F4F6F9';
const SHADE = '#C5CDD6';
const RAIN = '#4EA0E8';
const RAIN2 = '#3B8AD0';
const SNOW = '#D4ECFF';
const BOLT = '#FFD24A';
const FOG = '#D5DBE3';
const WIND = '#E0E5EC';
const HAIL = '#E8F2FA';

const CLOUD_D = 'M18 46.5h26.5c6.3 0 11.5-5.1 11.5-11.4 0-5.9-4.5-10.8-10.3-11.3C44.6 16.6 38.4 11 30.8 11c-6.8 0-12.6 4-14.8 9.8A10.8 10.8 0 0 0 6.5 32.4c0 7.8 5.2 14.1 11.5 14.1z';

function svg(inner) {
  return `<svg class="wi" viewBox="0 0 64 64" aria-hidden="true" focusable="false">${inner}</svg>`;
}

// A plain filled disc, no rays. Sized to fill about three-quarters of the icon box
// so it holds its own against the crescent moon after the rays are gone.
function sunAt(cx, cy, r) {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${SUN}"/>`;
}

// A fat filled crescent: outer edge around the lower left, bite from the upper
// right, both tips pointing up and to the right. Warm pale yellow, no outline.
function moonPath(cx, cy, r) {
  const r2 = r * 0.84;
  const ang = -40 * Math.PI / 180;
  const dist = r * 0.5;
  const dx = Math.cos(ang) * dist;
  const dy = Math.sin(ang) * dist;
  const d = Math.hypot(dx, dy);
  const a = (r * r - r2 * r2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r * r - a * a));
  const ux = dx / d;
  const uy = dy / d;
  const x1 = +(cx + ux * a - uy * h).toFixed(3);
  const y1 = +(cy + uy * a + ux * h).toFixed(3);
  const x2 = +(cx + ux * a + uy * h).toFixed(3);
  const y2 = +(cy + uy * a - ux * h).toFixed(3);
  const R = +r.toFixed(3);
  const IR = +r2.toFixed(3);
  return `<path fill="${MOON}" d="M${x1} ${y1}A${R} ${R} 0 1 1 ${x2} ${y2}A${IR} ${IR} 0 0 0 ${x1} ${y1}Z"/>`;
}

function cloud(x = 0, y = 0, s = 1, fill = CLOUD, shade = SHADE) {
  const t = `translate(${x} ${y})${s !== 1 ? ` scale(${s})` : ''}`;
  return `<g transform="${t}"><path d="${CLOUD_D}" fill="${shade}" transform="translate(0 1.5)"/><path d="${CLOUD_D}" fill="${fill}"/></g>`;
}

function drop(x, y, fill = RAIN, s = 1) {
  return `<path fill="${fill}" transform="translate(${x} ${y}) rotate(20) scale(${s})" d="M0-6.2c0 0-3.6 5.6-3.6 8.4a3.6 3.6 0 1 0 7.2 0c0-2.8-3.6-8.4-3.6-8.4z"/>`;
}

function flake(x, y, s = 1) {
  return `<g fill="none" stroke="${SNOW}" stroke-width="1.7" stroke-linecap="round" transform="translate(${x} ${y}) scale(${s})"><path d="M0-5.4v10.8M-4.7-2.7 4.7 2.7M-4.7 2.7 4.7-2.7"/></g>`;
}

function bolt(x = 0, y = 0, s = 1) {
  return `<path fill="${BOLT}" transform="translate(${x} ${y}) scale(${s})" d="M34.8 18.5 21.2 35.8h11.2L24.6 52.5l19-19.8H32.8z"/>`;
}

function pellet(x, y) {
  return `<ellipse cx="${x}" cy="${y}" rx="3.1" ry="3.6" fill="${HAIL}" transform="rotate(16 ${x} ${y})"/>`;
}

const ICONS = {
  sunny: () => sunAt(32, 32, 24),
  'clear-night': () => moonPath(32, 32, 22),
  partlycloudy: () => `${sunAt(46, 18, 15)}${cloud(0, 6, 1)}`,
  'partlycloudy-night': () => `${moonPath(46, 20, 12)}${cloud(0, 6, 1)}`,
  cloudy: () => `${cloud(3, 2, 0.92, SHADE, '#AAB3BE')}${cloud(-2, 6, 1)}`,
  fog: () => `${cloud(0, -2, 0.92, '#E4E8EE', SHADE)}<g fill="none" stroke="${FOG}" stroke-width="3.2" stroke-linecap="round"><path d="M10 42h36"/><path d="M14 50h30"/><path d="M12 58h28"/></g>`,
  rainy: () => `${cloud(0, -4, 1)}${drop(22, 54)}${drop(32, 58)}${drop(42, 54, RAIN2)}`,
  pouring: () => `${cloud(0, -8, 1)}${drop(16, 50, RAIN2, 0.92)}${drop(25, 56)}${drop(34, 51, RAIN2)}${drop(43, 57)}${drop(51, 51, RAIN, 0.92)}`,
  lightning: () => `${cloud(0, -6, 1)}${bolt(0, -2, 1)}`,
  'lightning-rainy': () => `${cloud(0, -8, 1)}${bolt(-1, -4, 1)}${drop(18, 56, RAIN2, 0.9)}${drop(48, 54, RAIN, 0.9)}`,
  snowy: () => `${cloud(0, -4, 1)}${flake(20, 54)}${flake(32, 58, 1.05)}${flake(44, 54)}`,
  'snowy-rainy': () => `${cloud(0, -4, 1)}${drop(20, 54, RAIN, 0.9)}${flake(32, 58)}${drop(46, 54, RAIN2, 0.9)}`,
  hail: () => `${cloud(0, -4, 1)}${pellet(20, 54)}${pellet(32, 58)}${pellet(44, 53)}`,
  windy: () => `<g fill="none" stroke="${WIND}" stroke-width="3.1" stroke-linecap="round"><path d="M8 22h32c4.2 0 7.5-3 7.5-6.4S44.2 9 40 9"/><path d="M8 34h38c4.8 0 8.5 3.4 8.5 7.4S50.8 49 46 49"/><path d="M8 46h24c3.6 0 6.4 2.6 6.4 5.6S35.6 57 32 57"/></g>`,
  'windy-variant': () => `<g fill="none" stroke="${WIND}" stroke-width="3.1" stroke-linecap="round"><path d="M8 22h32c4.2 0 7.5-3 7.5-6.4S44.2 9 40 9"/><path d="M8 34h38c4.8 0 8.5 3.4 8.5 7.4S50.8 49 46 49"/><path d="M8 46h24c3.6 0 6.4 2.6 6.4 5.6S35.6 57 32 57"/></g>`,
  exceptional: () => sunAt(32, 32, 24),
};

export function weatherSvg(condition, night) {
  let key = ICONS[condition] ? condition : 'partlycloudy';
  if (night) {
    if (condition === 'sunny' || condition === 'clear-night') key = 'clear-night';
    else if (condition === 'partlycloudy') key = 'partlycloudy-night';
  } else if (condition === 'clear-night') key = 'clear-night';
  const body = (ICONS[key] || ICONS.partlycloudy)();
  return svg(body);
}


const WEATHER_ART = {
  sunny: 'clear-day.png',
  exceptional: 'clear-day.png',
  'clear-night': 'clear-night.png',
  partlycloudy: 'partly-cloudy-day.png',
  'partlycloudy-night': 'partly-cloudy-night.png',
  cloudy: 'cloudy.png',
  'cloudy-night': 'cloudy-night.png',
  'rainy-night': 'rainy-night.png',
  rainy: 'rain.png',
  pouring: 'pouring.png',
  lightning: 'thunderstorm.png',
  'lightning-rainy': 'thunderstorm.png',
  snowy: 'snow.png',
  'snowy-rainy': 'snowy-rainy.png',
  hail: 'snowy-rainy.png',
  fog: 'fog.png',
  windy: 'wind.png',
  'windy-variant': 'wind.png',
};

export function weatherArtFile(condition, night) {
  let key = WEATHER_ART[condition] ? condition : 'partlycloudy';
  if (night) {
    if (condition === 'sunny' || condition === 'clear-night') key = 'clear-night';
    else if (condition === 'partlycloudy') key = 'partlycloudy-night';
    else if (condition === 'cloudy') key = 'cloudy-night';
    else if (condition === 'rainy' || condition === 'pouring') key = 'rainy-night';
  } else if (condition === 'clear-night') key = 'clear-night';
  return WEATHER_ART[key] || WEATHER_ART.partlycloudy;
}

export function weatherArt(condition, night) {
  const file = weatherArtFile(condition, night);
  return `<img class="wi" src="/img/weather/${file}" alt="" draggable="false">`;
}

// Thin-line condition icons for the compact sidebar weather strip (24×24, currentColor stroke).
function lineSvg(inner) {
  return `<svg class="cp-wx-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${inner}</svg>`;
}

const LINE = {
  sunny: () => '<circle cx="12" cy="12" r="3.35"/><path d="M12 3.4v2.1M12 18.5v2.1M3.4 12h2.1M18.5 12h2.1M5.8 5.8l1.5 1.5M16.7 16.7l1.5 1.5M5.8 18.2l1.5-1.5M16.7 7.3l1.5-1.5"/>',
  'clear-night': () => '<path d="M15.1 4.8A7.3 7.3 0 1 0 19.1 14.2 5.5 5.5 0 0 1 15.1 4.8z"/>',
  partlycloudy: () => '<circle cx="9.1" cy="8" r="2.55"/><path d="M9.1 3.6v1.35M4.7 8H3.3M5.6 4.6l1 .95M12.6 4.6l-1 .95"/><path d="M7.6 16.8h8.3a3.15 3.15 0 0 0 .15-6.3 4.25 4.25 0 0 0-8-1.25A3.25 3.25 0 0 0 7.6 16.8z"/>',
  'partlycloudy-night': () => '<path d="M10.6 5.1a3.35 3.35 0 1 0 2.15 5.45"/><path d="M7.6 16.8h8.3a3.15 3.15 0 0 0 .15-6.3 4.25 4.25 0 0 0-8-1.25A3.25 3.25 0 0 0 7.6 16.8z"/>',
  cloudy: () => '<path d="M7.2 17.2h9.6A3.7 3.7 0 0 0 17 10a4.9 4.9 0 0 0-9.2-1.4A3.85 3.85 0 0 0 7.2 17.2z"/>',
  rainy: () => '<path d="M7.2 14.4h9.6A3.7 3.7 0 0 0 17 7.2 4.9 4.9 0 0 0 7.8 5.8 3.85 3.85 0 0 0 7.2 14.4z"/><path d="M9 17.2 8.1 20.2M12.2 17.2 11.3 20.2M15.4 17.2 14.5 20.2"/>',
  pouring: () => '<path d="M7.2 13.6h9.6A3.7 3.7 0 0 0 17 6.4 4.9 4.9 0 0 0 7.8 5 3.85 3.85 0 0 0 7.2 13.6z"/><path d="M8.2 16.2 7.2 19.4M10.6 16.6 9.6 20M13.1 16.2 12.1 19.4M15.6 16.6 14.6 20"/>',
  snowy: () => '<path d="M7.2 14.4h9.6A3.7 3.7 0 0 0 17 7.2 4.9 4.9 0 0 0 7.8 5.8 3.85 3.85 0 0 0 7.2 14.4z"/><path d="M9.1 17.2v3.2M7.6 18.8h3M12 17.2v3.2M10.5 18.8h3M14.9 17.2v3.2M13.4 18.8h3"/>',
  'snowy-rainy': () => '<path d="M7.2 14.4h9.6A3.7 3.7 0 0 0 17 7.2 4.9 4.9 0 0 0 7.8 5.8 3.85 3.85 0 0 0 7.2 14.4z"/><path d="M9 17.2 8.1 20.2M14.9 17.2v3.2M13.4 18.8h3"/>',
  lightning: () => '<path d="M7.2 14.2h9.6A3.7 3.7 0 0 0 17 7 4.9 4.9 0 0 0 7.8 5.6 3.85 3.85 0 0 0 7.2 14.2z"/><path d="M12.6 13.2 10.2 18h2.3L11 21.4"/>',
  fog: () => '<path d="M7.4 11.4h9.2A3.4 3.4 0 0 0 16.8 5 4.6 4.6 0 0 0 8 3.8 3.55 3.55 0 0 0 7.4 11.4z"/><path d="M5.5 14.6h13M6.5 17.6h11M7.5 20.6h9"/>',
  windy: () => '<path d="M3.6 8.2h11.2a2.6 2.6 0 1 0-1.1-5"/><path d="M3.6 12.4h13.4a2.8 2.8 0 1 1-1.2 5.3"/><path d="M3.6 16.6h8.4a2.2 2.2 0 1 1-1 4.2"/>',
};

const LINE_ALIAS = {
  'lightning-rainy': 'lightning',
  'windy-variant': 'windy',
  hail: 'snowy-rainy',
  exceptional: 'cloudy',
};

export function weatherLineSvg(condition, night) {
  const raw = LINE_ALIAS[condition] || condition;
  let key = LINE[raw] ? raw : 'cloudy';
  if (night) {
    if (raw === 'sunny' || raw === 'clear-night') key = 'clear-night';
    else if (raw === 'partlycloudy') key = 'partlycloudy-night';
  } else if (raw === 'clear-night') key = 'clear-night';
  return lineSvg((LINE[key] || LINE.cloudy)());
}

