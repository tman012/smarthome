// v2.9.296: the phone's Home. Dark navy, quiet surfaces with room between them, tinted only when something is happening (a floor heating or
// cooling). Home: the weather, each floor, a card each for what is going on now (a TV or music, a game, the 3D printer, downloads, the
// vacuum), Continue Watching, the cameras, and who is at the door or on the calendar. Then Latest Media, and Upcoming Games. The bar at the bottom is part of Home, and every page is a sheet over it.
// Home stays mounted under those sheets. renderHome() runs on every change in the house and only touches the parts that read differently.
import { store, withOverlays } from '../store.js';
import { WEATHER, CLIMATE_PILLS, AUDIO_ROOMS, homeCameras, cameraLabel } from '../layout.js';
import { findClimate } from '../summary.js';
import { buildWeather, clock12 } from '../weather-model.js';
import { weatherArt } from '../wx.js';
import { skyKey, skyUrl } from '../sky.js';
import { esc, clamp } from '../util.js';
import { IC } from './icons.js';
import { appKeyFor, customLogoUrl, setAppLogos } from '../app-logos.js';
import { getJ, postJ } from './get-media.js';
import { openLumaCard, continueIn, wireLumaSearch, openSportsSheet } from './media.js';
import { gameCard } from './game-card.js';
import { vacuumView } from '../room-rows.js';
import { makeCam, TILE_MS } from './cameras.js';
import { API as P1S, getStatus, view } from './p1s.js';
import { trimmed } from './printer.js';

const TV_MS = 15000;
const DECK_MS = 30000;
const SOON_MS = 60000;
const GAME_MS = 15000; // while one is being played
const WX_MS = 600000;
const DAY = 86400000;
let tvs = null; // /api/tvs rooms
let deck = []; // /api/luma/continue: movies and episodes in progress, last watched first
let music = null; // /api/music/player while something plays
let forecast = null; // /api/weather: what the weather tile says is worked out from it
let events = []; // /api/calendar/events, today and tomorrow
let games = []; // /api/games/upcoming: the next football game of each team followed, and the Terps' next basketball game
let luma = null; // /api/luma/activity: what is downloading, and what arrived
let released = null; // /api/notifications: the newest movie from Newly Released
let seen = []; // /api/sightings: when a camera last saw a person
let print = null; // the 3D printer's status while it prints
let plate = { key: '', src: '' }; // the picture of what it prints
let cams = [];
let camSeen = null;
let paintNow = () => {};

const isOnTv = (t) => t.state === 'playing' || t.state === 'paused';

// What Spotify is playing, or null.
function playerCard(d) {
  if (!d || !d.active || !d.item) return null;
  const where = d.room === 'everywhere' ? 'Everywhere' : (AUDIO_ROOMS.find((r) => r.id === d.room) || {}).short || d.device || 'Spotify';
  return { playing: !!d.playing, where, title: d.item.title, sub: d.item.sub || '', art: d.item.art, pct: d.item.dur > 0 ? clamp(Math.round((Number(d.pos || 0) / d.item.dur) * 100), 0, 100) : 0 };
}

// ---------- weather and thermostats ----------
function weatherNow(ents) {
  const prefer = store.settings && store.settings.weather && store.settings.weather.entity;
  return buildWeather({ entity: ents[prefer] || ents[WEATHER] || null, sun: ents['sun.sun'] || null, climate: null, forecast, now: Date.now() });
}

// The place, the temperature and what it is doing down the left, a large picture on the right, over a soft view of the sky outside.
function weatherHtml(m) {
  if (!m.ok) return '<button type="button" class="hm-card hm-wx none" data-go="weather"><b>Weather unavailable</b></button>';
  const place = forecast && typeof forecast.location === 'string' ? forecast.location.trim() : '';
  const temp = m.temp == null ? '—' : `${m.temp}°`;
  return `<button type="button" class="hm-card hm-wx" data-go="weather" aria-label="${esc(['Weather', place, temp, m.label].filter(Boolean).join(', '))}"><i class="hm-sky${m.night ? ' night' : ''}" style="background-image:url('${esc(skyUrl(skyKey(m.condition, m.night)))}')"></i>
    <span class="hm-now">${place ? `<small>${esc(place)}</small>` : ''}<span class="hm-deg"><span class="hm-num">${temp}</span><b>${esc(m.label)}</b></span></span>${weatherArt(m.condition, m.night).replace('/img/weather/', '/img/weather-trim/')}</button>`;
}

const deg = (n) => (n == null || n === '' || !Number.isFinite(Number(n)) ? '' : `${Math.round(Number(n))}°`);
function climateHtml(ents) {
  const taken = [];
  return CLIMATE_PILLS.map((cfg) => {
    const id = findClimate(ents, cfg, taken);
    if (!id) return null;
    taken.push(id);
    const a = ents[id].attrs || {};
    const st = ents[id].state;
    const act = a.hvac_action === 'heating' ? 'heat' : a.hvac_action === 'cooling' ? 'cool' : '';
    const set = deg(a.temperature) || [deg(a.target_temp_low), deg(a.target_temp_high)].filter(Boolean).join('–');
    const line = st === 'unavailable' || st === 'unknown' ? 'Offline' : st === 'off' ? 'Off' : !set ? '' : act === 'heat' ? `Heating to ${set}` : act === 'cool' ? `Cooling to ${set}` : `Set to ${set}`;
    return `<button type="button" class="hm-card hm-floor ${act}" data-go="smarthome" data-sub="climate"><b>${esc(cfg.name)}</b>
      <span class="hm-num">${deg(a.current_temperature) || '—'}</span><small>${esc(line)}</small></button>`;
  }).join('');
}

// ---------- cards: everything going on now ----------
// One look for all of them: what it is on (with the app, or how far along it is, at the right), the picture beside the name, and the bar.
// shape: '' a wide still, 'sq' an album, 'tall' a poster, 'fit' a thing shown whole.
const card = ({ attr, icon, where, end = '', art, shape = '', none = IC.movies, title, sub = '', pct = 0, btn = '', cls = '' }) => `<div class="hm-play ${cls}${btn ? ' has-pp' : ''}">
  <button type="button" class="hm-play-open" ${attr}><span class="hm-p-head">${icon(18)}<span>${esc(where)}</span>${end && `<span class="hm-p-end">${end}</span>`}</span>
    <span class="hm-p-body"><span class="hm-p-art ${shape}">${art ? `<img src="${esc(art)}" alt="">` : none(24)}</span><span class="hm-p-tx"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span></span>
    <span class="hm-play-bar"${pct ? '' : ' hidden'}><i style="width:${pct}%"></i></span></button>${btn}</div>`;
const pp = (attr, playing, what) => `<button type="button" class="hm-pp" ${attr} aria-label="${playing ? 'Pause' : 'Play'} ${esc(what)}"><i>${playing ? IC.pause(13) : IC.play(13)}</i></button>`;
// The app: Plex's name, the logo uploaded in Settings, or its name.
function appMark(app) {
  if (!app) return '';
  if (app === 'Plex') return '<span class="hm-plex" role="img" aria-label="Plex">ple<svg viewBox="0 0 10 12" aria-hidden="true"><path d="M0 0h4.6L10 6l-5.4 6H0l5.2-6z"/></svg></span>';
  const url = customLogoUrl(app === 'Live TV' ? 'tiviglass' : appKeyFor(app));
  return url ? `<img src="${esc(url)}" alt="${esc(app)}">` : esc(app);
}
const remaining = (t) => `${Math.max(1, Math.round((t.dur - t.pos) / 60))} min remaining`;

function playingHtml() {
  const out = [];
  // what has a length first (a movie or episode), then the music, then live TV or an app that only says it is on
  const on = (tvs || []).filter(isOnTv);
  const tv = (t) => {
    const timed = t.dur > 0;
    const code = (/^S\d+ E\d+/.exec(t.sub || '') || [''])[0];
    return card({ attr: `data-tv="${esc(t.room)}"`, icon: IC.tvset, where: `${t.name} TV`, end: appMark(t.app), art: t.art, none: IC.tvset, title: t.title || t.app || 'On',
      sub: timed ? [code, remaining(t)].filter(Boolean).join(' · ') : t.sub || (t.state === 'playing' ? 'Playing' : 'Paused'),
      pct: timed ? clamp(Math.round((t.pos / t.dur) * 100), 1, 100) : 0, btn: timed ? pp(`data-tv-pp="${esc(t.room)}"`, t.state === 'playing', `${t.name} TV`) : '' });
  };
  out.push(...on.filter((t) => t.dur > 0).map(tv));
  if (music) out.push(card({ attr: 'data-go="media" data-sub="music"', icon: IC.speaker, where: music.where, end: appMark('Spotify'), art: music.art, shape: 'sq', none: IC.music, title: music.title, sub: music.sub, pct: music.pct, btn: pp(`data-music="${music.playing ? 'pause' : 'resume'}"`, music.playing, 'music') }));
  out.push(...on.filter((t) => !(t.dur > 0)).map(tv));
  return out.join('');
}

// Every movie and show in progress, last watched first, as Plex lists them, the one on a TV now included (v2.9.318).
// A tap asks: its page, or the room it goes on in.
function continueHtml() {
  return deck.map((x) => {
    const pct = x.progress > 0 ? clamp(Math.round(x.progress * 100), 3, 100) : 0;
    const art = x.art || x.poster;
    return `<button type="button" class="hm-cw" data-resume="${esc(x.rk)}"><span class="hm-cw-art">${art ? `<img src="${esc(art)}" alt="" loading="lazy">` : IC.movies(28)}${pct ? `<i><i style="width:${pct}%"></i></i>` : ''}</span><b>${esc(x.title)}</b><small>${esc(x.sub || '')}</small></button>`;
  }).join('');
}

// The picture of the plate, once for each print.
function loadPlate(s, done) {
  const key = s ? [s.printName, s.subtaskId, s.plateIdx, s.previewPlate].join('|') : '';
  if (key === plate.key) return;
  plate = { key, src: '' };
  if (!key) return;
  const im = new Image();
  im.onload = () => { if (plate.key === key) { plate.src = trimmed(im); done(); } };
  im.src = `${P1S}/preview?k=${encodeURIComponent(key)}`;
}

// The 3D printer, only while it prints.
function printHtml() {
  if (!print) return '';
  const v = view(print);
  const left = Number(print.remainingMin);
  const paused = v.state === 'Paused';
  return card({ attr: 'data-go="smarthome" data-sub="printer"', cls: 'hm-print', icon: IC.printer, where: print.displayName || '3D Printer', end: `${v.pct}%`, art: plate.src, shape: 'fit', none: IC.printer, title: paused ? 'Paused' : 'Printing',
    sub: left > 0 && !paused ? `Done around ${clock12(Date.now() + left * 60000)}` : v.label === v.state ? '' : v.label, pct: v.pct });
}

// What is downloading, a card each with how far it is.
const DOWNLOADS = 3;
const mbs = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB/s` : b > 0 ? `${Math.round(b / 1024)} KB/s` : '');
function downloadsHtml() {
  const all = ((luma && luma.active) || []).filter(Boolean);
  const attr = 'data-go="more" data-sub="activity"';
  const out = all.slice(0, DOWNLOADS).map((x) => {
    const known = ((luma && luma.recent) || []).find((y) => y.tmdb && y.tmdb === x.tmdb);
    const pct = Math.floor(clamp(Number(x.progress) || 0, 0, 1) * 100);
    const adding = x.status === 'importing';
    const stalled = x.status === 'stalled';
    return card({ attr, cls: 'hm-down', icon: IC.arrive, where: adding ? 'Downloaded' : 'Downloading', end: adding ? '' : `${pct}%`, art: x.poster, shape: 'tall', title: known ? known.title : String(x.title || '').replace(/\./g, ' '),
      sub: adding ? 'Adding to your library' : stalled ? 'Waiting for seeders' : [x.eta && `${x.eta} left`, mbs(x.speed)].filter(Boolean).join(', ') || 'Starting', pct: adding ? 100 : pct });
  });
  if (all.length > DOWNLOADS) out.push(card({ attr, cls: 'hm-down', icon: IC.arrive, where: 'Downloading', shape: 'tall', title: `${all.length - DOWNLOADS} more`, sub: 'See them all' }));
  return out.join('');
}

// The vacuum, from when it leaves its dock until it is back: where it is and for how long, or that it is stuck.
function vacuumHtml(ents) {
  return Object.keys(ents).filter((k) => k.startsWith('vacuum.') && ['cleaning', 'returning', 'paused', 'error'].includes(ents[k].state)).map((id) => {
    const v = vacuumView(id, ents[id], ents);
    const say = (what) => { const s = ents[`sensor.${id.slice(7)}_${what}`]; return s && !['unknown', 'unavailable', 'none', ''].includes(String(s.state)) ? String(s.state) : ''; };
    const min = Math.floor(Number(say('cleaning_time')) || 0);
    const room = say('current_room');
    const stuck = ents[id].state === 'error';
    return card({ attr: 'data-go="smarthome" data-sub="rooms"', cls: 'hm-vac', icon: IC.vacuum, where: ents[id].name || 'Vacuum', end: v.battery == null ? '' : `${v.battery}%`, shape: 'sq', none: IC.vacuum,
      title: stuck ? 'Needs help' : { cleaning: 'Cleaning', returning: 'Going back to its dock', paused: 'Paused' }[ents[id].state],
      sub: stuck ? say('vacuum_error').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : [room, min > 0 && `${min} min`].filter(Boolean).join(' · ') });
  }).join('');
}

// ---------- the lists ----------
const localDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function dayName(day) {
  if (day === localDay(Date.now())) return 'Today';
  if (day === localDay(Date.now() + DAY)) return 'Tomorrow';
  const far = day > localDay(Date.now() + 6 * DAY);
  return new Date(`${day}T12:00:00`).toLocaleDateString('en-US', far ? { weekday: 'short', month: 'short', day: 'numeric' } : { weekday: 'long' });
}

const ago = (t) => { const m = Math.floor((Date.now() - t) / 60000); return m < 1 ? 'Now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`; };
const row = (attr, lead, title, sub, end = '', cls = '') => `<button type="button" class="hm-row ${cls}" ${attr}>${lead}<span class="hm-tx"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${end && `<span class="hm-end">${end}</span>`}</button>`;
const disc = (icon, tone = '') => `<span class="hm-disc ${tone}">${icon}</span>`;
const poster = (x) => `<span class="hm-disc pic">${x.poster ? `<img src="${esc(x.poster)}" alt="" loading="lazy">` : (x.kind === 'show' ? IC.shows : IC.movies)(22)}</span>`;
const logo = (t) => (t.logo ? `<img src="${esc(t.logo)}" alt="">` : esc(t.abbr || ''));
const titleOf = (x) => `data-title="${x.kind === 'show' ? 'show' : 'movie'}::${Number(x.tmdb) || ''}"`;
const EPISODES = 2;
const WEEK = 7 * DAY;

// The newest movie from Newly Released (always first), the last two episodes, and a download that failed in the past day.
function arrivals() {
  const out = [];
  if (released) out.push({ at: Infinity, html: row(`data-title="movie:${esc((released.action || {}).rk || '')}:"`, poster({ poster: released.art, kind: 'movie' }), released.title, released.subtitle || '', ago(released.ts)) });
  const got = ((luma && luma.recent) || []).filter((x) => x && x.at);
  const eps = new Map();
  for (const x of got) {
    const k = [x.tmdb || x.title, x.season, x.episode].join();
    if (x.kind === 'show' && x.ok !== false && Date.now() - x.at < WEEK && eps.size < EPISODES && !eps.has(k)) eps.set(k, x);
  }
  for (const x of eps.values()) {
    const what = x.episode ? `Season ${Number(x.season)}, episode ${Number(x.episode)}` : x.season ? `Season ${Number(x.season)}` : x.episodeTitle || '';
    out.push({ at: x.at, html: row(x.tmdb ? titleOf(x) : 'data-go="more" data-sub="activity"', poster(x), x.title, what, ago(x.at)) });
  }
  const bad = got.find((x) => x.ok === false && Date.now() - x.at < DAY);
  if (bad) out.push({ at: bad.at, html: row('data-go="more" data-sub="activity"', poster(bad), bad.title, 'Download failed', ago(bad.at), 'bad') });
  return out;
}

const mediaHtml = () => arrivals().sort((a, b) => b.at - a.at).map((x) => x.html).join('');

function gamesHtml() {
  return games.filter((g) => g.state !== 'in').map((g) => { // one being played has its card above
    const at = Date.parse(g.kickoff);
    const when = [dayName(localDay(at)), g.timeValid !== false && clock12(at)].filter(Boolean).join(', ');
    // the Sports page is football only; a basketball game is watched from Live TV
    return row(`data-go="media" data-sub="${g.league === 'ncaam' ? 'livetv' : 'sports'}"`, `<span class="hm-disc">${logo(g.us)}</span>`, `${g.us.name} ${g.prep === 'at' ? 'at' : 'vs'} ${g.opp.name}`,
      [when, g.network].filter(Boolean).join(' on '));
  }).join('');
}

// Someone at a camera, and what is on the calendar today and tomorrow. Usually nothing.
const people = (ents) => Object.keys(ents).filter((k) => /^binary_sensor\..+_person$/.test(k)).map((id) => ({ id, cam: allCameras(ents).find((c) => c.startsWith(`camera.${id.slice(14, -7)}`)) })).filter((x) => x.cam);
function houseHtml(ents) {
  const now = Date.now();
  const today = localDay(now);
  const out = people(ents).filter((x) => ents[x.id].state === 'on').map((x) => row(`data-see="${esc(x.cam)}"`, disc(IC.user(22), 'warm'), `Person at ${cameraLabel(ents[x.cam].name || '')}`, 'Tap to see the camera', 'Now'));
  for (const e of events.filter((x) => (x.allDay ? x.end > today : Date.parse(x.end) > now)).slice(0, 3)) {
    const day = e.allDay ? (e.start > today ? e.start : today) : localDay(Date.parse(e.start));
    out.push(row('data-go="calendar"', disc(IC.calendar(22), 'cool'), e.title, e.allDay ? `${dayName(day)}, all day` : Date.parse(e.start) <= now ? `Until ${clock12(Date.parse(e.end))}` : `${dayName(day)}, ${clock12(Date.parse(e.start))}`));
  }
  return out.join('');
}

// ---------- cameras: the ones added in Settings, in its order ----------
const allCameras = (ents) => homeCameras(ents, store.settings);
// Nothing is asked for while the phone is asleep or a sheet covers Home.
const covered = (home) => document.hidden || !!home.closest('[inert]') || document.documentElement.dataset.lumaSheet !== undefined;

function paintCameras(home, ents) {
  const host = home.querySelector('[data-hm-cams]');
  const ids = allCameras(ents);
  if (host.dataset.ids === ids.join()) return;
  host.dataset.ids = ids.join();
  cams.forEach((c) => c.stop());
  host.parentElement.hidden = !ids.length;
  host.innerHTML = ids.map((id) => {
    const name = cameraLabel((ents[id] && ents[id].name) || id);
    return `<button type="button" class="hm-cam waiting" data-cam="${esc(id)}" aria-label="${esc(name)}, live and full screen">
      <div class="px-img cam-media"><img alt="" decoding="async"><video muted autoplay playsinline disablepictureinpicture tabindex="-1"></video></div>
      <span class="cam-live" hidden><i></i><span>Live</span></span><b>${esc(name)}</b><small></small>${IC.expand(16)}</button>`;
  }).join('');
  cams = [...host.querySelectorAll('[data-cam]')].map(makeCam);
  // Only the ones on screen are asked for pictures (some give nothing but live video).
  if (camSeen) camSeen.disconnect();
  camSeen = new IntersectionObserver((all) => { for (const e of all) { const c = cams.find((x) => x.tile === e.target); if (c) { c.near = e.isIntersecting; c.see(c.near && !covered(home)); } } }, { threshold: 0.3 });
  cams.forEach((c) => camSeen.observe(c.tile));
}

// On a camera's picture: when it last saw a person, for a day.
function paintSeen(home, ents) {
  const all = people(ents);
  home.querySelectorAll('.hm-cam').forEach((el) => {
    const at = Math.max(0, ...all.filter((x) => x.cam === el.dataset.cam).map((x) => (ents[x.id].state === 'on' ? Date.now() : (seen.find((y) => y.id === x.id) || {}).at || 0)));
    const say = Date.now() - at < DAY ? (ago(at) === 'Now' ? 'Person now' : `Person ${ago(at)} ago`) : '';
    const small = el.querySelector('small');
    if (small.textContent !== say) small.textContent = say;
  });
}

// ---------- mount ----------
const tab = (to, sub, icon, label, on = false) => `<button type="button" class="hm-tab${on ? ' on' : ''}" ${on ? 'data-home-top aria-current="page"' : `data-go="${to}" data-sub="${sub}"`}><i>${icon}</i><span>${label}</span></button>`;

function mount(stage, ctx) {
  stage.innerHTML = `<div class="hm" data-m-home>
    <header class="hm-head"><h1><button type="button" data-go="more" aria-haspopup="dialog" title="Menu">Home</button></h1>
      <input type="search" class="hm-in" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Movies, shows and people" aria-label="Search movies, shows and people">
      <button type="button" class="hm-rmt" data-go="smarthome" data-sub="tvs" aria-label="TV remote">${IC.remote(28)}</button>
      <button type="button" class="hm-find" data-find aria-label="Search movies and shows">${IC.search(28)}</button></header>
    <div class="hm-found"><div class="ls-pills">${[['all', 'All'], ['movies', 'Movies'], ['tv', 'TV'], ['people', 'People']].map(([k, n], i) => `<button type="button" class="ls-pill${i ? '' : ' on'}" data-ls-f="${k}">${n}</button>`).join('')}</div><div data-hm-out></div></div>
    <div data-hm="wx"></div>
    <div class="hm-floors" data-hm="clim"></div>
    <div class="hm-plays" data-hm="playing"></div>
    <div class="hm-plays" data-hm="live"></div>
    <div class="hm-plays" data-hm="print"></div>
    <div class="hm-plays" data-hm="down"></div>
    <div class="hm-plays" data-hm="vac"></div>
    <div class="hm-quick">${[['livetv', IC.livetv, 'Live TV'], ['sports', IC.sports, 'Sports'], ['music', IC.music, 'Music']].map(([sub, icon, name]) => `<button type="button" class="lh-pill" data-go="media" data-sub="${sub}">${icon(16)}<span>${name}</span></button>`).join('')}</div>
    <section hidden><h2>Continue Watching</h2><div class="hm-cws" data-hm="cont"></div></section>
    <div hidden><div class="hm-cams" data-hm-cams></div></div>
    <div class="hm-list hm-house" data-hm="house"></div>
    <section hidden><h2>Latest Media</h2><div class="hm-list" data-hm="media"></div></section>
    <section hidden><h2>Upcoming Games</h2><div class="hm-list" data-hm="games"></div></section>
    <nav class="hm-nav" aria-label="Main"><div>${tab('home', '', IC.home(25), 'Home', true)}${tab('smarthome', 'rooms', IC.bulb(25), 'Rooms')}<span></span>${tab('smarthome', 'cameras', IC.camera(25), 'Cameras')}${tab('media', '', IC.media(25), 'Media')}</div></nav>
  </div>`;
  const home = stage.firstElementChild;
  const shown = {};
  const put = (part, html) => {
    if (shown[part] === html) return;
    shown[part] = html;
    const el = home.querySelector(`[data-hm="${part}"]`);
    const x = el.scrollLeft;
    el.innerHTML = html;
    if (el.parentElement.matches('section')) el.parentElement.hidden = !html;
    if (x) el.scrollLeft = x;
  };
  const paint = () => {
    if (!home.isConnected) return;
    const ents = withOverlays();
    put('wx', weatherHtml(weatherNow(ents)));
    put('clim', climateHtml(ents));
    put('playing', playingHtml());
    put('live', games.filter((g) => g.state === 'in').map(gameCard).join(''));
    loadPlate(print, paint);
    put('print', printHtml());
    put('down', downloadsHtml());
    put('vac', vacuumHtml(ents));
    put('cont', continueHtml());
    put('house', houseHtml(ents));
    put('media', mediaHtml());
    put('games', gamesHtml());
    paintCameras(home, ents);
    paintSeen(home, ents);
  };
  paintNow = paint;

  const at = { tv: 0, deck: 0, wx: 0, soon: 0, games: 0, down: 0 };
  const look = async (now = false) => {
    if (covered(home)) { cams.forEach((c) => c.see(false)); return; }
    cams.forEach((c) => c.see(!!c.near));
    const t = Date.now();
    const jobs = [];
    if (now || t - at.tv >= TV_MS) {
      at.tv = t;
      jobs.push(getJ('/api/tvs').then((d) => { if (d && Array.isArray(d.rooms)) tvs = d.rooms; }));
      jobs.push(getJ('/api/music/player').then((d) => { music = playerCard(d); }));
    }
    if (now || t - at.deck >= DECK_MS) {
      at.deck = t;
      jobs.push(getJ('/api/luma/continue').then((d) => { if (d && Array.isArray(d.items)) deck = d.items.filter((x) => x && x.rk && x.title); }));
    }
    if (t - at.soon >= SOON_MS) {
      at.soon = t;
      jobs.push(getJ('/api/notifications').then((d) => { if (d && Array.isArray(d.items)) released = d.items.filter((x) => x && x.type === 'released').sort((a, b) => b.ts - a.ts)[0] || null; }));
      jobs.push(getJ('/api/sightings').then((d) => { if (d && Array.isArray(d.seen)) seen = d.seen; }));
      jobs.push(getStatus().then((s) => { print = s && view(s).active ? s : null; }));
      jobs.push(getJ(`/api/calendar/events?from=${localDay(t)}&to=${localDay(t + 2 * DAY)}`).then((d) => { if (d && Array.isArray(d.events)) events = d.events; }));
    }
    if (t - at.games >= (games.some((g) => g.state === 'in') ? GAME_MS : SOON_MS)) {
      at.games = t;
      jobs.push(getJ('/api/games/upcoming').then((d) => { if (d && Array.isArray(d.games)) games = d.games.filter((g) => g && g.us && g.opp); }));
    }
    if (now || t - at.down >= (luma && luma.active && luma.active.length ? 0 : 30000)) { // every look while something downloads
      at.down = t;
      jobs.push(getJ('/api/luma/activity?detail=1').then((d) => { if (d && Array.isArray(d.recent)) luma = d; }));
    }
    if (t - at.wx >= WX_MS) { at.wx = t; jobs.push(getJ('/api/weather').then((d) => { if (d) forecast = d; else at.wx = 0; })); }
    if (!jobs.length) return;
    jobs.forEach((j) => j.then(paint, () => {})); // each part as soon as it is known
    await Promise.allSettled(jobs);
  };
  home.look = look;
  setInterval(() => look(), TILE_MS);
  document.addEventListener('visibilitychange', () => { look(true); if (!document.hidden) paint(); });

  // Search happens here on Home: the heading becomes the field and what is found takes the place of the cards until it is closed.
  const input = home.querySelector('.hm-in');
  const finder = home.querySelector('.hm-find');
  const search = wireLumaSearch({ input, pills: home.querySelector('.hm-found .ls-pills'), out: home.querySelector('[data-hm-out]'), ctx, stack: true });
  const find = (on) => {
    home.classList.toggle('finding', on);
    finder.innerHTML = on ? IC.close(28) : IC.search(28);
    finder.setAttribute('aria-label', on ? 'Close search' : 'Search movies and shows');
    window.scrollTo(0, 0);
    if (on) input.focus(); // in the tap itself: an iPhone only brings the keyboard up then
    else { input.blur(); search.reset(); }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); else if (e.key === 'Escape') find(false); });

  home.addEventListener('click', async (e) => {
    const hit = (a) => e.target.closest(`[data-${a}]`);
    let b;
    if (!e.target.closest('button')) return;
    ctx.haptic(6);
    const finding = home.classList.contains('finding');
    if (hit('find')) find(!finding);
    else if (hit('home-top')) { if (finding) find(false); else window.scrollTo({ top: 0, behavior: 'smooth' }); }
    else if ((b = hit('see')) || (b = hit('cam'))) {
      const c = cams.find((x) => x.tile.dataset.cam === (b.dataset.see || b.dataset.cam));
      if (c) c.open(c.tile.querySelector('b').textContent);
    } else if ((b = hit('tv-pp')) || (b = hit('music'))) {
      b.disabled = true;
      const r = b.dataset.tvPp ? await postJ('/api/tvs/control', { room: b.dataset.tvPp, action: 'play_pause' }).catch(() => null) : await postJ('/api/music/control', { cmd: b.dataset.music }).catch(() => null);
      if (!r || r.ok === false) { ctx.toast('Couldn’t do that. Try again.'); b.disabled = false; return; }
      setTimeout(() => { b.disabled = false; look(true); }, 900);
    } else if ((b = hit('tv'))) ctx.go('smarthome', 'tvs', { room: b.dataset.tv });
    else if ((b = hit('resume'))) { const it = deck.find((x) => x.rk === b.dataset.resume); if (it) continueIn(it, ctx); }
    else if ((b = hit('game'))) openSportsSheet(ctx, b.dataset.game);
    else if ((b = hit('title'))) openLumaCard(...b.dataset.title.split(':'), ctx);
    else if ((b = hit('go'))) ctx.go(b.dataset.go, b.dataset.sub || '');
  });
  getJ('/api/app-logos').then((d) => { if (d && d.logos && setAppLogos(d.logos)) paint(); }, () => {});
  look(true);
}

// back: a page's sheet over Home just closed.
export function renderHome(stage, ctx, { back = false } = {}) {
  const home = stage.querySelector('[data-m-home]');
  if (!home) mount(stage, ctx);
  else if (back) home.look();
  paintNow();
}
