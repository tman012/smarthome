'use strict';
// v2.9.317: moving a Reolink camera (POST /api/camera/<id>/ptz). The buttons, zoom and second lens are found by device in Home
// Assistant's registry, never by name (the Living Room camera's are called mikey_*). A move runs until it is stopped, so the page says
// it is still holding every second and a camera nobody is holding is stopped here. Calls for one camera go out one at a time, in order.
const DIRS = ['left', 'right', 'up', 'down'];
const HAS_SPEED = 2; // the button's supported_features: reolink.ptz_move takes a speed
const fail = (status, error) => ({ ok: false, status, error });
const DEAD = new Set(['unavailable']);

// -> { action, dir?, value? } or null
function parsePtz(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  const keys = Object.keys(b).sort().join();
  if (b.action === 'move') return keys === 'action,dir' && DIRS.includes(b.dir) ? { action: 'move', dir: b.dir } : null;
  if (b.action === 'zoom') return keys === 'action,value' && Number.isFinite(b.value) ? { action: 'zoom', value: b.value } : null;
  return keys === 'action' && ['stop', 'home'].includes(b.action) ? { action: b.action } : null;
}

function createPtz({ ha, log = console, holdMs = 2500, speed = 20 } = {}) {
  const moving = new Map(); // device -> { dir, timer, stop }
  const lines = new Map(); // device -> the last call, so the next waits for it

  function parts(id) {
    const regs = (ha.registries && ha.registries.entities) || [];
    const cam = regs.find((e) => e.entity_id === id);
    if (!cam || cam.platform !== 'reolink' || !cam.device_id) return null;
    const live = (e) => { const s = ha.states.get(e.entity_id); return !!s && !DEAD.has(s.state); };
    const mine = regs.filter((e) => e.platform === 'reolink' && e.device_id === cam.device_id && !e.disabled_by && live(e));
    const one = (domain, key) => (mine.find((e) => e.translation_key === key && e.entity_id.startsWith(`${domain}.`)) || {}).entity_id || '';
    const p = { device: cam.device_id, stop: one('button', 'ptz_stop'), home: one('button', 'guard_go_to'), zoom: one('number', 'zoom'), tele: one('camera', 'telephoto_sub'), audio: one('switch', 'record_audio') };
    for (const d of DIRS) p[d] = one('button', `ptz_${d}`);
    p.move = !!p.stop && DIRS.every((d) => p[d]);
    return p;
  }

  // What the page needs to draw: {} for a camera with nothing to move.
  function info(id) {
    const p = parts(id);
    if (!p) return {};
    const out = {};
    if (p.audio && ha.states.get(p.audio).state === 'off') out.soundOff = true;
    if (!p.move) return out;
    out.ptz = { home: !!p.home };
    const z = p.zoom && ha.states.get(p.zoom);
    const { min, max } = (z && z.attributes) || {};
    // Zoom only shows on the second lens; without it there is nothing to see.
    if (p.tele && min > 0 && max > min) out.ptz.zoom = { value: Number(z.state) / min || 1, max: max / min, cam: p.tele };
    return out;
  }

  const queue = (dev, fn) => {
    const run = (lines.get(dev) || Promise.resolve()).then(fn);
    const tail = run.catch(() => {});
    lines.set(dev, tail);
    tail.then(() => { if (lines.get(dev) === tail) lines.delete(dev); });
    return run;
  };
  const press = (entity) => ha.callService('button', 'press', { entity_id: entity });

  function halt(p) {
    const m = moving.get(p.device);
    if (m) { clearTimeout(m.timer); moving.delete(p.device); }
    return queue(p.device, () => press(p.stop).catch(() => press(p.stop))); // a camera must not be left turning: asked twice
  }

  async function act(p, req) {
    if (req.action === 'stop') return halt(p);
    if (req.action === 'home') { if (moving.has(p.device)) await halt(p); return queue(p.device, () => press(p.home)); }
    if (req.action === 'zoom') {
      const { min, max, step = 1 } = ha.states.get(p.zoom).attributes;
      const value = Math.min(max, Math.max(min, Math.round((req.value * min) / step) * step));
      return ha.callService('number', 'set_value', { entity_id: p.zoom, value });
    }
    const was = moving.get(p.device);
    if (was) clearTimeout(was.timer);
    const m = { dir: req.dir, stop: p.stop, timer: setTimeout(() => { log.warn('[cam] a held move ended on its own'); halt(p).catch(() => {}); }, holdMs) };
    moving.set(p.device, m);
    if (was && was.dir === req.dir) return true; // still held
    const e = p[req.dir];
    const fast = (Number((ha.states.get(e).attributes || {}).supported_features) || 0) & HAS_SPEED;
    return queue(p.device, () => (fast ? ha.callService('reolink', 'ptz_move', { entity_id: e, speed }) : press(e)));
  }

  async function handle(id, req) {
    const p = parts(id);
    if (!p || !p.move || (req.action === 'home' && !p.home) || (req.action === 'zoom' && !p.zoom)) return fail(404, 'Not found');
    try { await act(p, req); return { ok: true }; } catch (e) {
      log.warn(`[cam] ${id} ${req.action} was not accepted (${(e && e.status) || 'error'})`);
      return fail(502, 'Home Assistant request failed');
    }
  }

  // The server is going away: nothing would stop a camera that is still turning.
  function stopAll() {
    return Promise.all([...moving].map(([device, m]) => halt({ device, stop: m.stop }).catch(() => {})));
  }

  return { info, handle, stopAll };
}

module.exports = { createPtz, parsePtz };
