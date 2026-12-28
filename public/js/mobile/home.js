// v2.9.280: the phone's Home. The house at a glance: a greeting, the weather over a picture of the sky outside, what is on, two cameras,
// the rooms, and what is playing. The bar at the bottom (with the orb in its middle) is part of Home; every page opens as a sheet over it.
// Home stays mounted under those sheets. renderHome() runs on every change in the house and only touches the parts that read differently.
import { store, withOverlays } from '../store.js';
import { WEATHER, CLIMATE_PILLS, SECURITY_CAMERAS, AUDIO_ROOMS, homeCameras, cameraLabel } from '../layout.js';
import { findClimate } from '../summary.js';
import { roomTemp } from '../room-rows.js';
import { buildWeather } from '../weather-model.js';
import { weatherArt } from '../wx.js';
import { skyKey, skyUrl } from '../sky.js';
import { esc } from '../util.js';
import { IC } from './icons.js';
import { getJ, postJ } from './get-media.js';
import { openLumaCard, rememberSeed } from './media.js';
import { lightsOn, roomCounts } from './smarthome.js';
import { makeCam, TILE_MS } from './cameras.js';
import { lastWatched } from './rails.js';

const TV_MS = 15000;
const LIVE_MS = 60000;
let tvs = null; // /api/tvs rooms
let music = null; // /api/music/player while something plays
let games = null; // live games right now
let cams = [];
let paintNow = () => {};

const greeting = (h) => (h >= 5 && h < 12 ? 'Good Morning' : h >= 12 && h < 17 ? 'Good Afternoon' : 'Good Evening');
const isOnTv = (t) => t.state === 'playing' || t.state === 'paused';
const degrees = (n) => (Number.isFinite(n) ? `${Math.round(n)}°` : '—');

function roomIcon(name) {
  const n = String(name).toLowerCase();
  if (/kitchen|dining/.test(n)) return IC.pot(22);
  if (/basement|theater|media/.test(n)) return IC.tv(22);
  if (/office/.test(n)) return IC.desk(22);
  if (/study|library/.test(n)) return IC.book(22);
  if (/foyer|entry|hall|garage/.test(n)) return IC.door(22);
  if (/living|family|den/.test(n)) return IC.sofa(22);
  return IC.bed(22);
}

function floorsNow(ents) {
  const taken = [];
  return CLIMATE_PILLS.map((cfg) => {
    const id = findClimate(ents, cfg, taken);
    if (!id) return null;
    taken.push(id);
    const a = ents[id].attrs || {};
    return { name: cfg.name, temp: a.current_temperature == null ? NaN : Number(a.current_temperature) };
  }).filter(Boolean);
}

// What Spotify is playing, or null.
function playerCard(d) {
  if (!d || !d.active || !d.item) return null;
  const where = d.room === 'everywhere' ? 'Everywhere' : (AUDIO_ROOMS.find((r) => r.id === d.room) || {}).short || d.device || 'Spotify';
  return { playing: !!d.playing, where, title: d.item.title, sub: d.item.sub ? `${d.item.sub} · Spotify` : 'Spotify', art: d.item.art };
}

// ---------- the parts ----------
function headHtml() {
  const d = new Date();
  return `<div><span class="hm-date">${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</span>
    <button type="button" class="hm-hi" data-go="more" aria-label="${greeting(d.getHours())}. Open the menu"><h1>${greeting(d.getHours())}</h1>${IC.down(20)}</button></div>`;
}

function weatherHtml(ents, floors) {
  const prefer = store.settings && store.settings.weather && store.settings.weather.entity;
  const m = buildWeather({ entity: ents[prefer] || ents[WEATHER] || null, sun: ents['sun.sun'] || null, climate: null, forecast: null, now: Date.now() });
  if (!m.ok && !floors.length) return '';
  return `<div class="hm-wx" style="background-image:url('${esc(skyUrl(m.ok ? skyKey(m.condition, m.night) : 'partly-night'))}')">
    <button type="button" class="hm-wx-now" data-go="weather"><span><small>Outside</small><span class="hm-wx-t"><b>${m.ok && m.temp != null ? `${m.temp}°` : '—'}</b><em>${esc(m.ok ? m.label : 'Weather unavailable')}</em></span></span>
      ${m.ok ? weatherArt(m.condition, m.night).replace('/img/weather/', '/img/weather-trim/') : ''}</button>
    ${floors.length ? `<button type="button" class="hm-wx-in" data-go="smarthome" data-sub="climate" aria-label="Climate">${floors.map((f, i) => `<span>${i ? IC.layers(19) : IC.home(19)}${esc(f.name)} <b>${degrees(f.temp)}</b></span>`).join('')}</button>` : ''}
  </div>`;
}

function tilesHtml(ents, floors, rooms) {
  const lit = lightsOn(rooms, ents);
  const on = tvs ? tvs.filter(isOnTv).length : 0;
  const tile = (go, sub, icon, name, line, warm = false) => `<button type="button" class="hm-tile${warm ? ' warm' : ''}" data-go="${go}" data-sub="${sub}">${icon}<b>${name}</b><small>${line}</small></button>`;
  return tile('smarthome', 'rooms', IC.bulb(22), 'Lights', lit ? `${lit} on` : 'All off', lit > 0)
    + tile('smarthome', 'climate', IC.climate(22), 'Climate', floors.length ? degrees(floors[0].temp) : '—')
    + tile('smarthome', 'tvs', IC.remote(22), 'TVs', !tvs ? '…' : on ? `${on} on` : 'All off')
    + tile('media', 'sports', IC.trophy(22), 'Sports', games ? `${games} live` : 'Scores');
}

function roomsHtml(ents, rooms) {
  return rooms.map((r) => {
    const { on } = roomCounts(r, ents);
    const t = roomTemp(r.config, ents, r.name);
    const tv = tvs && tvs.some((x) => x.room === r.key && isOnTv(x));
    const line = [on ? `${on} ${on === 1 ? 'light' : 'lights'}` : tv ? 'TV on' : 'Off', t && `${t.text}°`].filter(Boolean).join(' · ');
    return `<button type="button" class="hm-room" data-room="${esc(r.key)}">${roomIcon(r.name)}<b>${esc(r.name)}</b><small>${on || tv ? '<i class="hm-dot"></i>' : ''}${esc(line)}</small></button>`;
  }).join('');
}

function playingHtml(again) {
  const card = ({ attr, art, where, dot = true, title, sub, pct = 0, btn = '' }) => `<div class="hm-play"><button type="button" class="hm-play-open" ${attr}>
    <span class="hm-art">${art ? `<img src="${esc(art)}" alt="">` : IC.tv(24)}</span>
    <span class="hm-play-tx"><small>${dot ? '<i class="hm-dot"></i>' : ''}${esc(where)}</small><b>${esc(title)}</b><small>${esc(sub)}</small></span></button>${btn}${pct ? `<span class="hm-play-bar"><i style="width:${pct}%"></i></span>` : ''}</div>`;
  const cards = [];
  if (music) {
    cards.push(card({ attr: 'data-go="media" data-sub="music"', art: music.art, where: music.where, dot: music.playing, title: music.title, sub: music.sub,
      btn: `<button type="button" class="hm-pp" data-music="${music.playing ? 'pause' : 'resume'}" aria-label="${music.playing ? 'Pause' : 'Play'} music">${music.playing ? IC.pause(20) : IC.play(20)}</button>` }));
  }
  // what has a length first (a movie or episode), then the rest (live TV, an app that only says it is on)
  for (const t of (tvs || []).filter(isOnTv).sort((a, b) => (b.dur > 0) - (a.dur > 0))) {
    cards.push(card({ attr: `data-tv="${esc(t.room)}"`, art: t.art, where: `${t.name} TV`, dot: t.state === 'playing', title: t.title || t.app || 'On', sub: [t.sub, t.app !== t.title && t.app].filter(Boolean).join(' · ') || (t.state === 'playing' ? 'Playing' : 'Paused'),
      pct: t.dur > 0 ? Math.min(100, Math.round((t.pos / t.dur) * 100)) : 0,
      btn: t.dur > 0 ? `<button type="button" class="hm-pp" data-tv-pp="${esc(t.room)}" aria-label="${t.state === 'playing' ? 'Pause' : 'Play'} ${esc(t.name)}">${t.state === 'playing' ? IC.pause(20) : IC.play(20)}</button>` : '' }));
  }
  if (!cards.length && tvs) {
    const c = lastWatched(again);
    if (c) {
      rememberSeed(c.kind, c);
      cards.push(card({ attr: `data-title="${esc(`${c.kind === 'show' ? 'show' : 'movie'}:${c.rk || ''}:${c.tmdb || ''}`)}"`, art: c.poster || c.art, where: 'Continue watching', dot: false, title: c.title, sub: c.subtitle || '', pct: c.progress > 0 ? Math.max(3, Math.min(100, Math.round(c.progress * 100))) : 0 }));
    }
  }
  return cards.join('');
}

// ---------- cameras: the front door and the driveway when they are shown in Settings, else the first two that are ----------
function twoCameras(ents) {
  const all = homeCameras(ents, store.settings);
  const first = SECURITY_CAMERAS.map((ids) => [...ids].reverse().find((id) => all.includes(id))).filter(Boolean); // the lighter stream of each
  return [...new Set([...first, ...all])].slice(0, 2);
}
// Nothing is asked for while the phone is asleep or a sheet covers Home.
const covered = (home) => document.hidden || !!home.closest('[inert]') || document.documentElement.dataset.lumaSheet !== undefined;

function paintCameras(home, ents) {
  const host = home.querySelector('[data-hm-cams]');
  const ids = twoCameras(ents);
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
  if (!covered(home)) cams.forEach((c) => c.see(true));
}

// ---------- mount ----------
const go = (tab, sub, icon, label, on = false) => `<button type="button" class="hm-tab${on ? ' on' : ''}" ${on ? 'data-home-top aria-current="page"' : `data-go="${tab}" data-sub="${sub}"`}>${icon}<span>${label}</span></button>`;
const head = (title, link, tab, sub = '') => `<div class="hm-h"><h2>${title}</h2><button type="button" data-go="${tab}" data-sub="${sub}">${link}${IC.chev(16)}</button></div>`;

function mount(stage, ctx) {
  stage.innerHTML = `<div class="hm" data-m-home>
    <div class="hm-glow" aria-hidden="true"></div><div class="hm-top-fade" aria-hidden="true"></div>
    <header class="hm-head"><div data-hm="head"></div>
      <button type="button" class="hm-bell" data-bell aria-label="Notifications">${IC.bell(22)}<i data-home-notif-badge ${ctx.unreadNotifs ? '' : 'hidden'}></i></button></header>
    <div data-hm="wx"></div>
    <div class="hm-tiles" data-hm="tiles"></div>
    <section hidden>${head('Cameras', 'View all', 'smarthome', 'cameras')}<div class="hm-cams" data-hm-cams></div></section>
    <section>${head('Rooms', 'View all', 'smarthome', 'rooms')}<div class="hm-rooms" data-hm="rooms"></div></section>
    <section>${head('Media', 'Explore', 'media')}<div class="hm-plays" data-hm="playing"></div>
      <div class="hm-chips">${[['movies', IC.movies, 'Movies'], ['shows', IC.shows, 'Shows'], ['music', IC.music, 'Music'], ['livetv', IC.livetv, 'Live TV']].map(([k, ic, l]) => `<button type="button" data-go="media" data-sub="${k}">${ic(18)}${l}</button>`).join('')}</div></section>
    <nav class="hm-nav" aria-label="Main"><div>${go('home', '', IC.home(23), 'Home', true)}${go('smarthome', 'rooms', IC.more(23), 'Rooms')}<span></span>${go('smarthome', 'cameras', IC.camera(23), 'Cameras')}${go('media', '', IC.media(23), 'Media')}</div></nav>
  </div>`;
  const home = stage.firstElementChild;
  const shown = {};
  const put = (part, html) => {
    if (shown[part] === html) return;
    shown[part] = html;
    const el = home.querySelector(`[data-hm="${part}"]`);
    const x = el.scrollLeft;
    el.innerHTML = html;
    if (x) el.scrollLeft = x;
  };
  const paint = () => {
    if (!home.isConnected) return;
    const ents = withOverlays();
    const rooms = ctx.getRooms();
    const floors = floorsNow(ents);
    put('head', headHtml());
    put('wx', weatherHtml(ents, floors));
    put('tiles', tilesHtml(ents, floors, rooms));
    put('rooms', roomsHtml(ents, rooms));
    put('playing', playingHtml(paint));
    paintCameras(home, ents);
  };
  paintNow = paint;

  const at = { tv: 0, live: 0 };
  const look = async (now = false) => {
    if (covered(home)) { cams.forEach((c) => c.see(false)); return; }
    cams.forEach((c) => c.see(true));
    const t = Date.now();
    const jobs = [];
    if (now || t - at.tv >= TV_MS) {
      at.tv = t;
      jobs.push(getJ('/api/tvs').then((d) => { if (d && Array.isArray(d.rooms)) tvs = d.rooms; }));
      jobs.push(getJ('/api/music/player').then((d) => { music = playerCard(d); }));
    }
    if (t - at.live >= LIVE_MS) { at.live = t; jobs.push(getJ('/gd/api/live').then((d) => { if (d && Array.isArray(d.games)) games = d.games.length; })); }
    if (!jobs.length) return;
    await Promise.all(jobs.map((j) => j.catch(() => {})));
    paint();
  };
  home.look = look;
  setInterval(() => { look(); if (!document.hidden) put('head', headHtml()); }, TILE_MS);
  document.addEventListener('visibilitychange', () => { look(true); if (!document.hidden) paint(); });

  home.addEventListener('click', async (e) => {
    const hit = (a) => e.target.closest(`[data-${a}]`);
    let b;
    if (!e.target.closest('button')) return;
    ctx.haptic(6);
    if (hit('bell')) ctx.openNotifications();
    else if (hit('home-top')) window.scrollTo({ top: 0, behavior: 'smooth' });
    else if ((b = hit('cam'))) cams.find((c) => c.tile === b).open(b.querySelector('b').textContent);
    else if ((b = hit('room'))) ctx.go('smarthome', 'room', { key: b.dataset.room });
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
