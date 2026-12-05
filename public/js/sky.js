// Weather sky (v2.9.182): the backdrop behind the Weather screen, the sidebar's Outside card and the idle weather card follows the
// current condition AND day or night. Fourteen self-contained looks bundled in /img/sky (seven conditions, each with a day and a night
// sky; the night ones are dark navy with a moon and stars as the weather allows). Nothing is fetched from outside.
export const SKY_KINDS = ['clear', 'partly', 'cloudy', 'rain', 'snow', 'storm', 'fog'];

const KIND = {
  sunny: 'clear', 'clear-night': 'clear', exceptional: 'clear',
  partlycloudy: 'partly', windy: 'partly',
  cloudy: 'cloudy', 'windy-variant': 'cloudy',
  rainy: 'rain', pouring: 'rain',
  snowy: 'snow', 'snowy-rainy': 'snow', hail: 'snow',
  lightning: 'storm', 'lightning-rainy': 'storm',
  fog: 'fog',
};

// Home Assistant's condition to one of the seven looks. An unknown or missing condition gets the calm partly cloudy sky.
export const skyKind = (cond) => KIND[String(cond || '').toLowerCase()] || 'partly';

// 'clear-night' is a night condition by definition, whatever the sun entity says.
export function skyKey(cond, night) {
  const c = String(cond || '').toLowerCase();
  return `${skyKind(c)}-${night || c === 'clear-night' ? 'night' : 'day'}`;
}

export const SKY_KEYS = SKY_KINDS.flatMap((k) => [`${k}-day`, `${k}-night`]);
export const skyUrl = (key, small = false) => `/img/sky/${SKY_KEYS.includes(key) ? key : 'partly-night'}${small ? '-sm' : ''}.jpg`;

const FADE_MS = 1400;

// Paints the sky into `el` (a positioned, clipped box). The first look appears at once; a change fades the new look in over the old one
// (soft crossfade, no reload) and drops the old layer afterward. Calling it again with the same key does nothing.
export function applySky(el, key, { small = false, fade = FADE_MS } = {}) {
  if (!el || !key) return;
  const want = `${key}${small ? '-sm' : ''}`;
  if (el.dataset.sky === key && el.dataset.skyShown === want) return;
  el.dataset.sky = key;
  el.dataset.skyShown = want;
  const token = String((Number(el.dataset.skyTok) || 0) + 1);
  el.dataset.skyTok = token;
  const url = skyUrl(key, small);
  const layers = () => [...el.children].filter((c) => c.classList && c.classList.contains('sky-l'));
  const show = () => {
    if (el.dataset.skyTok !== token) return; // a newer look was asked for while this one loaded
    const first = layers().length === 0;
    const l = document.createElement('i');
    l.className = 'sky-l';
    l.style.backgroundImage = `url("${url}")`;
    if (!first) l.style.transitionDuration = `${fade}ms`;
    el.appendChild(l);
    if (first) { l.classList.add('in'); return; }
    void l.offsetWidth;
    l.classList.add('in');
    setTimeout(() => { if (el.dataset.skyTok !== token) return; layers().forEach((o) => { if (o !== l) o.remove(); }); }, fade + 120);
  };
  if (layers().length === 0 || typeof Image === 'undefined') { show(); return; }
  const img = new Image();
  let done = false;
  const go = () => { if (!done) { done = true; show(); } };
  img.onload = go; img.onerror = go;
  setTimeout(go, 1500);
  img.src = url;
}
