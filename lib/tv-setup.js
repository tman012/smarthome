'use strict';
// v2.9.315: Add a TV, from a room's A/V section on the phone. The steps are those of Luma's own Add room (Settings > Rooms), sent to the same
// /api/rooms routes. The room has the name it has here. Luma lets our key set up a new room and nothing else; app.js lets only the house in.
const { slug } = require('./tvs');

const ID = /^[\w-]{1,40}$/;
const OWN = /^(10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}$/; // an address in a home
const SELF = { android: 'adb', roku: 'roku', kodi: 'none' }; // how Luma turns each on by itself
const PORTS = { android: 5555, roku: 8060, kodi: 8080 };
// What went wrong, in words (Luma's hints)
const WHY = {
  wrong_port: 'The TV didn’t answer on that port.',
  unreachable: 'Couldn’t reach the TV. Check that it’s on and the address is right.',
  unauthorized: 'Choose Allow on the TV, then try again.',
  needs_pairing: 'Choose Allow on the TV, then try again.',
  refused: 'Choose Allow on the TV, then try again.',
  timeout: 'The TV took too long. Choose Allow on it, then try again.',
  pair_failed: 'Pairing didn’t work. Get a new code on the TV and try again.',
  connect_failed: 'Paired, but couldn’t connect. Check the connect port.',
  roku_unreachable: 'Couldn’t reach the Roku TV. Check that it’s on and the address is right.',
  roku_disabled: 'Turn on Control by mobile apps on the Roku TV.',
  not_roku: 'That address isn’t a Roku TV.',
  kodi_unreachable: 'Couldn’t reach Kodi. Check that it’s open and the address is right.',
  kodi_auth: 'Check the Kodi username and password.',
  not_kodi: 'That address isn’t Kodi.',
};
const text = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const isIp = (v) => OWN.test(v) && v.split('.').every((x) => Number(x) <= 255);
const port = (v, or) => { if (v === '' || v == null) return or; const n = Number(v); return Number.isInteger(n) && n > 0 && n < 65536 ? n : null; };
const no = (status, error) => ({ status, j: { ok: false, error } });

module.exports = function createTvSetup({ up, log = console }) {
  let busy = false;
  const path = (id, rest = '') => `/api/rooms/${id}${rest}`;
  const refused = (r) => (r.status === 401 || r.status === 403 ? no(502, 'Luma didn’t allow that. It may need its update first.') : no(502, 'Couldn’t reach Luma. Try again.'));
  const roomIn = (j, name) => (j && Array.isArray(j.rooms) ? j.rooms : []).find((r) => r && ID.test(String(r.id)) && slug(r.name) === slug(name));

  async function connect(b) {
    const name = text(b.room, 40); const host = text(b.host, 40);
    if (!slug(name) || !Object.hasOwn(PORTS, b.type)) return no(400, 'Invalid request');
    if (!isIp(host)) return no(400, 'Enter the TV’s IP address, like 192.168.1.20.');
    const on = port(b.port, PORTS[b.type]);
    if (!on) return no(400, 'Enter a port from 1 to 65535.');
    const body = { port: on, player: { host, platform: b.type === 'android' ? 'android_tv' : b.type === 'roku' ? 'roku' : 'network' } };
    if (b.type !== 'roku') body.player.name = `${name} TV`.slice(0, 40); // a Roku says its own
    if (b.type === 'android' && (b.code || b.pairPort)) {
      const code = String(b.code || '').replace(/[\s-]/g, ''); const pair = port(b.pairPort, null);
      if (!/^\d{6}$/.test(code) || !pair || !b.port) return no(400, 'To pair, enter the pairing port, the 6-digit code and the connect port.');
      Object.assign(body, { pair_port: pair, pair_code: code });
    }
    if (b.type === 'kodi') Object.assign(body, { service: 'kodi', kodi_username: text(b.user, 80), kodi_password: typeof b.pass === 'string' ? b.pass.slice(0, 120) : '' });

    const now = await up('/api/settings/rooms', { timeout: 10000 });
    if (!now.ok || !now.j) return refused(now);
    let room = roomIn(now.j, name);
    if (room && (room.devices || []).length) return no(409, `${name} already has a TV.`);
    const made = !room;
    if (made) {
      const r = await up('/api/rooms', { method: 'POST', body: { name } });
      room = r.ok ? roomIn(r.j, name) : null;
      if (!room) return refused(r);
    }
    const r = await up(path(room.id, '/connect'), { method: 'POST', body, timeout: 90000 }); // it waits for Allow on the TV
    if (r.ok && r.j && r.j.ok) { log.log(`[tv-setup] ${name}: ${b.type} connected`); return { status: 200, j: { ok: true, id: String(room.id) } }; }
    if (made) await up(path(room.id), { method: 'DELETE' }); // Luma keeps it if the TV got there after all
    const hint = r.j && String(r.j.hint || '');
    log.log(`[tv-setup] ${name}: ${b.type} not connected (${/^[a-z_]{1,30}$/.test(hint) ? hint : r.status})`);
    return r.status === 401 || r.status === 403 ? refused(r) : no(502, Object.hasOwn(WHY, hint) ? WHY[hint] : 'Couldn’t connect to the TV. Try again.');
  }

  // How the TV turns on. Without this Luma wakes it over the connection it just made.
  async function power(b) {
    const id = String(b.id || '');
    if (!ID.test(id)) return no(400, 'Invalid request');
    let body;
    if (b.wake === 'homeassistant' && /^scene\.[a-z0-9_]{1,100}$/.test(b.scene)) body = { wake: b.wake, ha_power_entity: b.scene };
    else if (b.wake === 'harmony' && isIp(text(b.hub, 40))) body = { wake: b.wake, harmony_hub: text(b.hub, 40), harmony_activity: text(b.activity, 80), harmony_volume_device: text(b.volume, 80), harmony_nav_device: '' };
    else return no(400, b.wake === 'harmony' ? 'Enter the hub’s IP address.' : 'Pick a scene.');
    const r = await up(path(id), { method: 'PUT', body });
    return r.ok ? { status: 200, j: { ok: true } } : refused(r);
  }
  async function scenes() {
    const r = await up('/api/rooms/options/ha');
    return r.ok && r.j ? { status: 200, j: { ok: true, scenes: (r.j.entities || []).map((e) => ({ id: String(e.id), name: text(e.name, 80) })) } } : refused(r);
  }
  // Luma only asks a hub that is saved on a room, so the hub is saved first; the TV keeps turning on by itself until Harmony is chosen.
  async function hub(b) {
    const id = String(b.id || ''); const ip = text(b.hub, 40);
    if (!ID.test(id) || !Object.hasOwn(SELF, b.type) || !isIp(ip)) return no(400, 'Enter the hub’s IP address.');
    const s = await up(path(id), { method: 'PUT', body: { harmony_hub: ip, wake: SELF[b.type] } });
    if (!s.ok) return refused(s);
    const r = await up(`/api/rooms/options/harmony?hub=${encodeURIComponent(ip)}`, { timeout: 30000 });
    if (!r.ok || !r.j || !r.j.ok) return no(502, 'Couldn’t reach that hub.');
    const names = (a) => (Array.isArray(a) ? a.map((x) => text(x, 80)).filter(Boolean) : []);
    return { status: 200, j: { ok: true, activities: names(r.j.activities), devices: names(r.j.devices) } };
  }
  return async function handle(method, rest, b) {
    if (method === 'GET') return rest === '/scenes' ? scenes() : null;
    if (method !== 'POST') return null;
    if (rest === '/power') return power(b);
    if (rest === '/hub') return hub(b);
    if (rest !== '/connect') return null;
    if (busy) return no(409, 'A TV is already being added.');
    busy = true;
    try { return await connect(b); } finally { busy = false; }
  };
};
