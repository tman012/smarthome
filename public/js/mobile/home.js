// v2.9.282: the phone's Home, drawn as the house is right now. The real sky runs to the edges of the screen and the house says how it is in
// a sentence over it (each bright phrase opens what it names). Under that: what is playing, then every room as a window that is lit when its
// lights are on, then the cameras, what is coming up, and the ways into Media. The bar at the bottom is part of Home; every page is a sheet over it.
// Home stays mounted under those sheets. renderHome() runs on every change in the house and only touches the parts that read differently.
import { store, call, withOverlays } from '../store.js';
import { WEATHER, CLIMATE_PILLS, SECURITY_CAMERAS, AUDIO_ROOMS, homeCameras, cameraLabel } from '../layout.js';
import { findClimate } from '../summary.js';
import { roomTemp } from '../room-rows.js';
import { roomPhotoUrl, customPhotoUrl } from '../room-photos.js';
import { setBrightness } from '../controls.js';
import { buildWeather, clock12 } from '../weather-model.js';
import { skyKey, skyUrl } from '../sky.js';
import { esc, clamp } from '../util.js';
import { IC } from './icons.js';
import { getJ, postJ } from './get-media.js';
import { openLumaCard, rememberSeed } from './media.js';
import { roomCounts, dimmableIds } from './smarthome.js';
import { makeCam, TILE_MS } from './cameras.js';
import { getStatus, view } from './p1s.js';
import { lastWatched } from './rails.js';

const TV_MS = 15000;
const SOON_MS = 60000;
const WX_MS = 600000;
const HOLD_MS = 380;
const DAY = 86400000;
let tvs = null; // /api/tvs rooms
let music = null; // /api/music/player while something plays
let forecast = null; // /api/weather: what the sentence says about the weather is worked out from it
let events = []; // /api/calendar/events, today and tomorrow
let games = []; // /api/games: the next game of each team followed
let print = null; // the 3D printer's status while it prints
let cams = [];
let camSeen = null;
let paintNow = () => {};

const greeting = (h) => (h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 17 ? 'Good afternoon' : 'Good evening');
const isOnTv = (t) => t.state === 'playing' || t.state === 'paused';
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

function floorsNow(ents) {
  const taken = [];
  return CLIMATE_PILLS.map((cfg) => {
    const id = findClimate(ents, cfg, taken);
    if (!id) return null;
    taken.push(id);
    const t = (ents[id].attrs || {}).current_temperature;
    return { name: cfg.name, temp: t == null || !Number.isFinite(Number(t)) ? null : Math.round(Number(t)) };
  }).filter((f) => f && f.temp != null);
}

// What Spotify is playing, or null.
function playerCard(d) {
  if (!d || !d.active || !d.item) return null;
  const where = d.room === 'everywhere' ? 'Everywhere' : (AUDIO_ROOMS.find((r) => r.id === d.room) || {}).short || d.device || 'Spotify';
  return { playing: !!d.playing, where, title: d.item.title, sub: d.item.sub ? `${d.item.sub} · Spotify` : 'Spotify', art: d.item.art };
}

// ---------- the sentence ----------
// Links, not buttons: a button can't wrap in the middle of a line.
const say = (text, tab, sub = '') => `<a href="#${tab}${sub && `/${sub}`}" data-go="${tab}" data-sub="${sub}">${esc(text)}</a>`;
const lit = (ents, rooms) => rooms.map((r) => ({ r, ids: roomCounts(r, ents).ids.filter((id) => ents[id].state === 'on') })).filter((x) => x.ids.length);
const litIds = (ents, rooms) => [...new Set(lit(ents, rooms).flatMap((x) => x.ids))];

function weatherNow(ents) {
  const prefer = store.settings && store.settings.weather && store.settings.weather.entity;
  return buildWeather({ entity: ents[prefer] || ents[WEATHER] || null, sun: ents['sun.sun'] || null, climate: null, forecast, now: Date.now() });
}

function sentenceHtml(ents, rooms, m) {
  const out = [];
  // someone a camera sees comes first
  for (const id of Object.keys(ents)) {
    const who = /^binary_sensor\.(.+)_person$/.exec(id);
    if (!who || ents[id].state !== 'on') continue;
    const cam = allCameras(ents).find((c) => c.startsWith(`camera.${who[1]}`));
    if (cam) out.push(`<a href="#smarthome/security" class="now" data-see="${esc(cam)}">Someone is at the ${esc(cameraLabel(ents[cam].name || who[1]).toLowerCase())}.</a>`);
  }
  if (m.ok) {
    if (m.temp != null) out.push(`${say(`${m.temp}° outside`, 'weather')}.`);
    const then = (m.briefing && m.briefing.text) || m.label;
    if (then) out.push(`<span data-hm-wx-say>${esc(then.replace(/ · /g, '. '))}</span>.`);
  }
  const floors = floorsNow(ents);
  if (floors.length) {
    const all = floors.map((f) => f.temp);
    const [lo, hi] = [Math.min(...all), Math.max(...all)];
    out.push(`${say(hi - lo < 3 ? `${lo === hi ? '' : `${lo}–`}${hi}° inside` : floors.map((f) => `${f.temp}° ${f.name}`).join(', '), 'smarthome', 'climate')}.`);
  }
  const on = lit(ents, rooms);
  if (!on.length) out.push(rooms.length ? 'All lights are off.' : '');
  else if (on.length > 2) out.push(`Lights on in ${say(`${on.length} rooms`, 'smarthome', 'rooms')}.`);
  else out.push(`Lights on in ${on.map((x) => `<a href="#smarthome/rooms" data-room="${esc(x.r.key)}">${esc(x.r.name)}</a>`).join(' and ')}.`);
  return out.filter(Boolean).join(' ');
}

// ---------- the rooms: windows ----------
const layers = (r) => {
  const on = roomPhotoUrl(r);
  const off = customPhotoUrl(`${r.key}__off`); // the room's own picture with the lights off, or the lit one in moonlight
  return { on, off: off ? `url('${off}')` : on ? `linear-gradient(#3c4c80, #2b3a69), url('${on}')` : '' };
};
// How bright the picture is: the room's lights, each by its own level, over all it has.
function glow(ids, ents) {
  if (!ids.length) return 0;
  const sum = ids.reduce((t, id) => { const v = ents[id]; const b = Number(v.attrs && v.attrs.brightness); return t + (v.state !== 'on' ? 0 : b > 0 ? Math.min(1, b / 255) : 1); }, 0);
  return sum ? 0.5 + 0.5 * (sum / ids.length) : 0;
}

function paintRooms(host, ents, all, dimming) {
  const rooms = all.filter((r) => roomPhotoUrl(r) || roomCounts(r, ents).ids.length); // nothing to see and nothing to switch: it is on the Rooms page
  const pics = rooms.map(layers);
  const key = JSON.stringify(rooms.map((r, i) => [r.key, r.name, pics[i]]));
  if (host.shown !== key) {
    const first = host.shown == null;
    host.shown = key;
    // The first window is a wide one, and so is the last when that leaves a gap.
    host.innerHTML = rooms.map((r, i) => `<div class="hm-win${i === 0 || (i === rooms.length - 1 && rooms.length % 2 === 0) ? ' wide' : ''}" data-win="${esc(r.key)}" style="--i:${i}">
      <i class="hm-off" style="background-image:${esc(pics[i].off)}"></i><i class="hm-on" style="background-image:${pics[i].on ? `url('${esc(pics[i].on)}')` : ''}"></i>
      <button type="button" class="hm-room" data-room="${esc(r.key)}"><b>${esc(r.name)}<sup></sup></b><small></small></button>
      <button type="button" class="hm-lamp" data-lamp="${esc(r.key)}">${IC.bulb(19)}</button><span class="hm-dim" aria-hidden="true"></span></div>`).join('');
    if (first) { host.classList.add('dusk'); void host.offsetWidth; setTimeout(() => host.classList.remove('dusk'), 1600); } // the house lights come up, room by room
  }
  rooms.forEach((r, i) => {
    const w = host.children[i];
    if (dimming === r.key) return; // under a finger
    const { on, ids } = roomCounts(r, ents);
    const t = roomTemp(r.config, ents, r.name);
    const tv = (tvs || []).find((x) => x.room === r.key && isOnTv(x));
    const line = tv ? tv.title || tv.app || 'TV on' : on ? `${plural(on, 'light')} on` : ids.length ? 'Off' : '';
    const now = JSON.stringify([on, t && t.text, line, glow(ids, ents), !!tv]);
    if (w.now === now) return;
    w.now = now;
    w.classList.toggle('on', on > 0);
    w.classList.toggle('tv', !!tv);
    w.querySelector('.hm-on').style.opacity = String(glow(ids, ents));
    w.querySelector('sup').textContent = t ? `${t.text}°` : '';
    w.querySelector('small').textContent = line;
    const lamp = w.querySelector('.hm-lamp');
    lamp.hidden = !ids.length;
    lamp.setAttribute('aria-pressed', String(on > 0));
    lamp.setAttribute('aria-label', `${r.name} lights`);
  });
}

// Press a room, then slide: its lights dim, and the picture with them. The level is sent once, when the finger lifts.
function wireDim(host, ctx, roomOf, done) {
  let timer = 0; let from = null; let d = null;
  const quit = () => { clearTimeout(timer); timer = 0; };
  const eat = (e) => { e.preventDefault(); e.stopPropagation(); };
  const show = () => { d.w.style.setProperty('--pct', `${d.pct}%`); d.w.querySelector('.hm-dim').textContent = `${d.pct}%`; d.w.querySelector('.hm-on').style.opacity = String(0.35 + 0.65 * (d.pct / 100)); };
  host.addEventListener('pointerdown', (e) => {
    quit();
    const w = e.target.closest('[data-win]');
    if (!w || e.target.closest('.hm-lamp') || !e.isPrimary || e.button || d) return;
    from = [e.clientX, e.clientY];
    timer = setTimeout(() => {
      const r = roomOf(w.dataset.win);
      const ents = withOverlays();
      const can = r ? dimmableIds(r, ents) : [];
      if (!can.length) return;
      const on = can.filter((id) => ents[id].state === 'on');
      const b = on.map((id) => Number(ents[id].attrs.brightness) || 255);
      const pct = b.length ? Math.max(1, Math.round(b.reduce((x, y) => x + y, 0) / b.length / 2.55)) : 1;
      d = { w, key: r.key, ids: on.length ? on : can, start: pct, pct, moved: false };
      document.addEventListener('click', eat, true);
      w.classList.add('dimming');
      ctx.haptic(14);
      show();
    }, HOLD_MS);
  });
  const end = (e) => {
    quit();
    if (!d) return;
    const was = d;
    d = null;
    was.w.classList.remove('dimming');
    was.w.now = '';
    if (was.moved && e.type === 'pointerup') { ctx.haptic(8); was.ids.forEach((id) => setBrightness(id, was.pct)); }
    setTimeout(() => document.removeEventListener('click', eat, true), 80);
    done();
  };
  window.addEventListener('pointermove', (e) => {
    if (!e.isPrimary || !from) return;
    if (!d) { if (timer && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 8) quit(); return; }
    const dx = e.clientX - from[0];
    if (!d.moved && Math.abs(dx) < 6) return;
    d.moved = true;
    d.pct = clamp(Math.round(d.start + (dx / Math.min(d.w.offsetWidth, 240)) * 100), 1, 100);
    show();
  });
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  host.addEventListener('touchmove', (e) => { if (d) e.preventDefault(); }, { passive: false }); // the page doesn't scroll under a slide
  host.addEventListener('contextmenu', (e) => e.preventDefault());
  return () => (d ? d.key : '');
}

// ---------- what is playing ----------
const card = ({ attr, art, wide = false, where, live = true, title, sub, pct = 0, btn = '' }) => `<div class="hm-play${wide ? '' : ' small'}">${art ? `<i class="hm-art" style="background-image:url('${esc(art)}')"></i>` : ''}
  <button type="button" class="hm-play-open" ${attr}><small>${live ? '<i class="hm-dot"></i>' : ''}${esc(where)}</small><b>${esc(title)}</b><small>${esc(sub)}</small></button>${btn}${pct ? `<span class="hm-play-bar"><i style="width:${pct}%"></i></span>` : ''}</div>`;
const pp = (attr, playing, what) => `<button type="button" class="hm-pp" ${attr} aria-label="${playing ? 'Pause' : 'Play'} ${esc(what)}">${playing ? IC.pause(22) : IC.play(22)}</button>`;

function playingHtml() {
  const out = [];
  // what has a length first (a movie or episode), then the music, then live TV or an app that only says it is on
  const on = (tvs || []).filter(isOnTv);
  const tv = (t) => card({ attr: `data-tv="${esc(t.room)}"`, art: t.art, wide: t.dur > 0, where: `${t.name} TV`, live: t.state === 'playing', title: t.title || t.app || 'On',
    sub: [t.sub, t.app !== t.title && t.app].filter(Boolean).join(' · ') || (t.state === 'playing' ? 'Playing' : 'Paused'),
    pct: t.dur > 0 ? Math.min(100, Math.round((t.pos / t.dur) * 100)) : 0, btn: t.dur > 0 ? pp(`data-tv-pp="${esc(t.room)}"`, t.state === 'playing', t.name) : '' });
  out.push(...on.filter((t) => t.dur > 0).map(tv));
  if (music) out.push(card({ attr: 'data-go="media" data-sub="music"', art: music.art, where: music.where, live: music.playing, title: music.title, sub: music.sub, btn: pp(`data-music="${music.playing ? 'pause' : 'resume'}"`, music.playing, 'music') }));
  out.push(...on.filter((t) => !(t.dur > 0)).map(tv));
  return out.join('');
}

// Nothing playing: what was being watched last.
function resumeHtml(again) {
  if (!tvs || music || tvs.some(isOnTv)) return '';
  const c = lastWatched(again);
  if (!c) return '';
  rememberSeed(c.kind, c);
  return card({ attr: `data-title="${esc(`${c.kind === 'show' ? 'show' : 'movie'}:${c.rk || ''}:${c.tmdb || ''}`)}"`, art: c.art || c.poster, wide: !!c.art, where: 'Continue watching', live: false, title: c.title, sub: c.subtitle || '',
    pct: c.progress > 0 ? clamp(Math.round(c.progress * 100), 3, 100) : 0 });
}

// ---------- up next: the print under way, today's and tomorrow's calendar, the next game ----------
const localDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function dayName(day) {
  if (day === localDay(Date.now())) return 'Today';
  if (day === localDay(Date.now() + DAY)) return 'Tomorrow';
  return new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' });
}

function soonHtml() {
  const row = (attr, icon, title, sub, end = '') => `<button type="button" class="hm-next" ${attr}><span class="hm-next-ic">${icon}</span><span class="hm-next-tx"><b>${esc(title)}</b><small>${esc(sub)}</small></span>${end}</button>`;
  const now = Date.now();
  const out = [];
  if (print) {
    const v = view(print);
    const left = Number(print.remainingMin);
    out.push(row('data-go="smarthome" data-sub="printer"', IC.printer(22), print.displayName || '3D print', left > 0 && v.state !== 'Paused' ? `Done around ${clock12(now + left * 60000)}` : v.label, `<span class="hm-ring" style="--p:${v.pct}">${v.pct}%</span>`));
  }
  const today = localDay(now);
  for (const e of events.filter((x) => (x.allDay ? x.end > today : Date.parse(x.end) > now)).slice(0, 3)) {
    const c = /^#[0-9a-f]{6}$/i.test(e.color || '') ? e.color : '';
    const day = e.allDay ? (e.start > today ? e.start : today) : localDay(Date.parse(e.start));
    out.push(row(`data-go="calendar"${c ? ` style="--c:${c}"` : ''}`, IC.calendar(22), e.title, e.allDay ? `${dayName(day)}, all day` : Date.parse(e.start) <= now ? `Until ${clock12(Date.parse(e.end))}` : `${dayName(day)}, ${clock12(Date.parse(e.start))}`));
  }
  for (const g of games) {
    const at = Date.parse(g.kickoff);
    const live = g.state === 'in';
    if (!live && !(g.state === 'pre' && at - now < 7 * DAY)) continue;
    const logo = (t) => (t.logo ? `<img src="${esc(t.logo)}" alt="">` : '');
    out.push(row('data-go="media" data-sub="sports"', logo(g.us), `${g.us.name} ${g.prep === 'at' ? 'at' : 'vs'} ${g.opp.name}`,
      live ? [g.quarter, g.clock].filter(Boolean).join(', ') || 'Live now' : [`${dayName(localDay(at))}, ${clock12(at)}`, g.network].filter(Boolean).join(' on '),
      live ? `<span class="hm-score">${esc(`${g.us.score || 0}–${g.opp.score || 0}`)}</span>` : `<span class="hm-opp">${logo(g.opp)}</span>`));
  }
  return out.join('');
}

// ---------- cameras: every one shown in Settings, the front door and the driveway first ----------
function allCameras(ents) {
  const all = homeCameras(ents, store.settings);
  const first = SECURITY_CAMERAS.map((ids) => [...ids].reverse().find((id) => all.includes(id))).filter(Boolean); // the lighter stream of each
  return [...new Set([...first, ...all])];
}
// Nothing is asked for while the phone is asleep or a sheet covers Home.
const covered = (home) => document.hidden || !!home.closest('[inert]') || document.documentElement.dataset.lumaSheet !== undefined;

function paintCameras(home, ents) {
  const host = home.querySelector('[data-hm-cams]');
  const ids = allCameras(ents);
  if (host.dataset.ids === ids.join()) return;
  host.dataset.ids = ids.join();
  cams.forEach((c) => c.stop());
  host.closest('section').hidden = !ids.length;
  host.innerHTML = ids.map((id) => {
    const name = cameraLabel((ents[id] && ents[id].name) || id);
    return `<button type="button" class="hm-cam waiting" data-cam="${esc(id)}" aria-label="${esc(name)}, live and full screen">
      <div class="px-img cam-media"><img alt="" decoding="async"><video muted autoplay playsinline disablepictureinpicture tabindex="-1"></video></div>
      <span class="cam-live" hidden><i></i><span>Live</span></span><b>${esc(name)}</b>${IC.expand(16)}</button>`;
  }).join('');
  cams = [...host.querySelectorAll('[data-cam]')].map(makeCam);
  // Only the ones on screen are asked for pictures (some give nothing but live video).
  if (camSeen) camSeen.disconnect();
  camSeen = new IntersectionObserver((all) => { for (const e of all) { const c = cams.find((x) => x.tile === e.target); if (c) { c.near = e.isIntersecting; c.see(c.near && !covered(home)); } } }, { threshold: 0.3 });
  cams.forEach((c) => camSeen.observe(c.tile));
}

// ---------- mount ----------
const tab = (to, sub, icon, label, on = false) => `<button type="button" class="hm-tab${on ? ' on' : ''}" ${on ? 'data-home-top aria-current="page"' : `data-go="${to}" data-sub="${sub}"`}>${icon}<span>${label}</span></button>`;
const WATCH = [['livetv', IC.livetv, 'Live TV'], ['movies', IC.movies, 'Movies'], ['shows', IC.shows, 'Shows'], ['music', IC.music, 'Music'], ['sports', IC.sports, 'Sports']];

function mount(stage, ctx) {
  stage.innerHTML = `<div class="hm" data-m-home>
    <div class="hm-sky" aria-hidden="true"></div><div class="hm-top-fade" aria-hidden="true"></div>
    <header class="hm-head"><div class="hm-hi" data-hm="hi"></div><p class="hm-say" data-hm="say"></p><div class="hm-acts" data-hm="acts"></div></header>
    <div class="hm-plays" data-hm="playing"></div>
    <section class="hm-rooms" aria-label="Rooms" data-hm-rooms></section>
    <section hidden><h2>Cameras</h2><div class="hm-cams" data-hm-cams></div></section>
    <section class="hm-soon"><h2>Up next</h2><div data-hm="soon"></div></section>
    <section><h2>Watch and listen</h2><div class="hm-plays" data-hm="resume"></div>
      <div class="hm-watch">${WATCH.map(([k, ic, l]) => `<button type="button" data-go="media" data-sub="${k}">${ic(24)}<span>${l}</span></button>`).join('')}</div></section>
    <nav class="hm-nav" aria-label="Main"><div>${tab('home', '', IC.home(23), 'Home', true)}${tab('smarthome', 'cameras', IC.camera(23), 'Cameras')}<span></span>${tab('media', '', IC.media(23), 'Media')}${tab('more', '', IC.menu(23), 'Menu')}</div></nav>
  </div>`;
  const home = stage.firstElementChild;
  const roomsEl = home.querySelector('[data-hm-rooms]');
  const roomOf = (key) => ctx.getRooms().find((r) => r.key === key);
  const shown = {};
  const put = (part, html) => {
    if (shown[part] === html) return;
    shown[part] = html;
    const el = home.querySelector(`[data-hm="${part}"]`);
    const x = el.scrollLeft;
    el.innerHTML = html;
    if (x) el.scrollLeft = x;
  };
  let armed = false; let armTimer = 0;
  const disarm = () => { armed = false; clearTimeout(armTimer); };
  const paintHi = () => { const d = new Date(); put('hi', `<h1>${greeting(d.getHours())}</h1><span>${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</span>`); };
  const paint = () => {
    if (!home.isConnected) return;
    const ents = withOverlays();
    const rooms = ctx.getRooms();
    const m = weatherNow(ents);
    const sky = `url("${skyUrl(m.ok ? skyKey(m.condition, m.night) : 'partly-night')}")`;
    const skyEl = home.querySelector('.hm-sky');
    if (skyEl.shown !== sky) { skyEl.shown = sky; skyEl.style.backgroundImage = sky; }
    const n = litIds(ents, rooms).length;
    if (!n) disarm();
    paintHi();
    put('say', sentenceHtml(ents, rooms, m));
    put('acts', `${n ? `<button type="button" data-lights-off class="${armed ? 'armed' : ''}">${IC.bulb(18)}${armed ? 'Tap again to turn off' : `Turn off ${plural(n, 'light')}`}</button>` : ''}<button type="button" data-leaving>${IC.leave(18)}Leaving home</button>`);
    put('playing', playingHtml());
    put('resume', resumeHtml(paint));
    put('soon', soonHtml());
    home.querySelector('.hm-soon').hidden = !shown.soon;
    paintRooms(roomsEl, ents, rooms, dimming());
    paintCameras(home, ents);
  };
  const dimming = wireDim(roomsEl, ctx, roomOf, () => paint());
  paintNow = paint;

  const at = { tv: 0, wx: 0, soon: 0 };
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
    if (t - at.soon >= SOON_MS) {
      at.soon = t;
      jobs.push(getStatus().then((s) => { print = s && view(s).active ? s : null; }));
      jobs.push(getJ('/api/games').then((d) => { if (d && d.ok) games = [d.game1, d.game2].filter((g) => g && g.us && g.opp); }));
      jobs.push(getJ(`/api/calendar/events?from=${localDay(t)}&to=${localDay(t + 2 * DAY)}`).then((d) => { if (d && Array.isArray(d.events)) events = d.events; }));
    }
    if (t - at.wx >= WX_MS) { at.wx = t; jobs.push(getJ('/api/weather').then((d) => { if (d) forecast = d; else at.wx = 0; })); }
    if (!jobs.length) return;
    jobs.forEach((j) => j.then(paint, () => {})); // each part as soon as it is known
    await Promise.allSettled(jobs);
  };
  home.look = look;
  setInterval(() => { look(); if (!document.hidden) paintHi(); }, TILE_MS);
  document.addEventListener('visibilitychange', () => { look(true); if (!document.hidden) paint(); });

  const turn = (ids, to) => ids.forEach((id) => call(id, id.split('.')[0], `turn_${to}`, {}, { state: to }));
  home.addEventListener('click', async (e) => {
    const hit = (a) => e.target.closest(`[data-${a}]`);
    let b;
    if (e.target.closest('a')) e.preventDefault();
    if (!e.target.closest('button, a')) return;
    ctx.haptic(6);
    if (hit('home-top')) window.scrollTo({ top: 0, behavior: 'smooth' });
    else if (hit('lights-off')) {
      if (!armed) { armed = true; armTimer = setTimeout(() => { disarm(); paint(); }, 4000); paint(); return; }
      disarm();
      turn(litIds(withOverlays(), ctx.getRooms()), 'off');
      paint();
    } else if (hit('leaving')) ctx.openLeaving();
    else if ((b = hit('lamp'))) {
      const r = roomOf(b.dataset.lamp);
      if (!r) return;
      const { on, ids } = roomCounts(r, withOverlays());
      turn(ids, on ? 'off' : 'on');
    } else if ((b = hit('see')) || (b = hit('cam'))) {
      const c = cams.find((x) => x.tile.dataset.cam === (b.dataset.see || b.dataset.cam));
      if (c) c.open(c.tile.querySelector('b').textContent);
    } else if ((b = hit('room'))) ctx.go('smarthome', 'room', { key: b.dataset.room });
    else if ((b = hit('tv-pp')) || (b = hit('music'))) {
      b.disabled = true;
      const r = b.dataset.tvPp ? await postJ('/api/tvs/control', { room: b.dataset.tvPp, action: 'play_pause' }).catch(() => null) : await postJ('/api/music/control', { cmd: b.dataset.music }).catch(() => null);
      if (!r || r.ok === false) { ctx.toast('Couldn’t do that. Try again.'); b.disabled = false; return; }
      setTimeout(() => { b.disabled = false; look(true); }, 900);
    } else if ((b = hit('tv'))) ctx.go('smarthome', 'tvs', { room: b.dataset.tv });
    else if ((b = hit('title'))) openLumaCard(...b.dataset.title.split(':'), ctx);
    else if ((b = hit('go'))) ctx.go(b.dataset.go, b.dataset.sub || '');
  });
  look(true);
}

// back: a page's sheet over Home just closed.
export function renderHome(stage, ctx, { back = false } = {}) {
  const home = stage.querySelector('[data-m-home]');
  if (!home) mount(stage, ctx);
  else if (back) home.look();
  paintNow();
}
