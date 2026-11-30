'use strict';
// Zigbee (ZHA) button presses from Home Assistant start a shuffled season on a TV
// through Luma's existing shuffle-to-TV path (lib/luma.js). Room and show come from
// settings.buttons, edited on the Settings page (Buttons); room, show and cooldown are read on every press.

const SHORT_COMMANDS = new Set([
  'remote_button_short_press',
  'short_press',
  'toggle',
  'on',
]);

function eventData(ev) {
  if (!ev || typeof ev !== 'object') return {};
  if (ev.data && typeof ev.data === 'object') return ev.data;
  return ev;
}

function pressOf(ev) {
  const data = eventData(ev);
  const command = String(data.command || '').toLowerCase();
  if (command === 'press_type') {
    const args = data.args;
    let n = null;
    if (Array.isArray(args) && args.length) {
      const first = args[0];
      n = Number(first && typeof first === 'object' && first.press_type != null ? first.press_type : first);
    } else if (args && typeof args === 'object' && args.press_type != null) {
      n = Number(args.press_type);
    } else if (data.params && data.params.press_type != null) {
      n = Number(data.params.press_type);
    }
    if (n === 0) return 'short';
    if (n === 1) return 'double';
    if (n === 2) return 'long';
    return null;
  }
  if (SHORT_COMMANDS.has(command)) return 'short';
  if (command === 'remote_button_double_press' || command === 'double_press' || command === 'off') return 'double';
  if (command === 'remote_button_long_press' || command === 'long_press' || command === 'step' || command === 'move') return 'long';
  return null;
}

function eventDevice(ev) {
  const data = eventData(ev);
  return {
    deviceId: String(data.device_id || ''),
    ieee: String(data.device_ieee || data.ieee || '').toLowerCase(),
  };
}

function bindingMatches(b, ev) {
  if (!b || b.enabled === false) return false;
  const d = eventDevice(ev);
  if (b.deviceId && d.deviceId && String(b.deviceId).toLowerCase() === d.deviceId.toLowerCase()) return true;
  if (b.deviceIeee && d.ieee && String(b.deviceIeee).toLowerCase() === d.ieee) return true;
  return false;
}

function titleNorm(s) {
  return String(s || '').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
}

function titlePrefix(title, q) {
  const t = titleNorm(title);
  if (!t.startsWith(q)) return false;
  if (t.length === q.length) return true;
  return !/[a-z0-9]/.test(t[q.length]);
}

function pickShow(results, query) {
  const shows = (results || []).filter((x) => x && (x.kind === 'show' || x.type === 'show') && x.rk && x.title);
  if (!shows.length) return null;
  const q = titleNorm(query);
  if (!q) return null;
  const exact = shows.find((s) => titleNorm(s.title) === q);
  if (exact) return exact;
  const prefix = shows.filter((s) => titlePrefix(s.title, q) && q.length >= 4);
  if (prefix.length === 1) return prefix[0];
  const inc = shows.filter((s) => titleNorm(s.title).includes(q) && q.length >= 8);
  if (inc.length === 1) return inc[0];
  return null;
}

function pickSeason(seasons, random) {
  const list = (seasons || []).filter((s) => s && s.n > 0 && s.rk && (s.count == null || s.count > 0));
  if (!list.length) return null;
  const rnd = typeof random === 'function' ? random : Math.random;
  const i = Math.floor(rnd() * list.length);
  return list[Math.min(Math.max(0, i), list.length - 1)];
}

async function resolveRoom(luma, room) {
  const want = String(room || '').trim();
  if (!want) return { error: 'No room configured' };
  if (!luma || typeof luma.rooms !== 'function') return { error: 'Luma rooms are not available' };
  const rs = await luma.rooms();
  const rooms = (rs && rs.rooms) || [];
  const byId = rooms.find((r) => r && r.id === want);
  if (byId) return { room: byId };
  const q = want.toLowerCase();
  const byName = rooms.filter((r) => r && String(r.name || '').toLowerCase() === q);
  if (byName.length === 1) return { room: byName[0] };
  if (!rooms.length) return { error: 'Could not read Luma rooms' };
  return { error: `Unknown room: ${want}` };
}

function createButtons(opts = {}) {
  const ha = opts.ha;
  const settings = opts.settings;
  const luma = opts.luma;
  const plex = opts.plex;
  const log = opts.log || console;
  const random = opts.random || Math.random;
  const debounceMs = opts.debounceMs == null ? 1500 : Number(opts.debounceMs);
  const forceDry = opts.dryRun === true || process.env.SMARTHOME_BUTTON_DRY_RUN === '1';
  const nowFn = typeof opts.now === 'function' ? opts.now : Date.now;
  const last = new Map();
  const inflight = new Set();
  const cooldownUntil = new Map();
  let subId = null;
  let stopped = true;
  let subscribed = false;
  let onReady = null;

  function bindings() {
    const st = settings && typeof settings.get === 'function' ? settings.get() : settings;
    return (st && st.buttons && Array.isArray(st.buttons.items) ? st.buttons.items : []).filter(Boolean);
  }

  function dryEnabled() {
    if (forceDry) return true;
    const st = settings && typeof settings.get === 'function' ? settings.get() : settings;
    return !!(st && st.buttons && st.buttons.dryRun);
  }

  function cooldownSeconds(b) {
    const n = Number(b && b.cooldownSeconds);
    if (b && b.cooldownSeconds != null && b.cooldownSeconds !== '' && Number.isFinite(n) && n >= 0) return Math.min(86400, Math.round(n));
    return 1800; // 30 minutes
  }

  function failCooldownSeconds(b) {
    return Math.min(15, cooldownSeconds(b));
  }

  // The cooldown is measured from the end of the last shuffle with the seconds in settings now, so a change in Settings applies at once.
  function cooldownLeft(key, b) {
    const c = cooldownUntil.get(key);
    if (!c) return 0;
    const secs = c.failed ? failCooldownSeconds(b) : cooldownSeconds(b);
    const left = c.at + secs * 1000 - nowFn();
    return left > 0 ? left : 0;
  }

  async function resolveBinding(b) {
    const showQ = String((b && b.show) || '').trim();
    if (!showQ && !(b && b.rk)) return { error: 'No show configured' };
    const roomRes = await resolveRoom(luma, b.room);
    if (roomRes.error) return roomRes;
    let show = null;
    if (b.rk && plex && typeof plex.show === 'function') {
      try { show = await plex.show(b.rk); } catch { show = null; }
    }
    if (!show && plex && typeof plex.search === 'function') {
      let r;
      try { r = await plex.search(showQ); } catch { r = null; }
      const hit = pickShow(r && r.results, showQ);
      if (hit && typeof plex.show === 'function') {
        try { show = await plex.show(hit.rk); } catch { show = hit; }
        if (!show) show = hit;
      } else {
        show = hit;
      }
    }
    if (!show || !show.rk) return { error: `Couldn't find ${showQ || 'that show'} in the library` };
    const season = pickSeason(show.seasons, random);
    if (!season) return { error: `${show.title || showQ} has no seasons to shuffle` };
    return {
      binding: { id: b.id, name: b.name },
      show: { title: show.title || showQ, rk: String(show.rk) },
      season: { n: season.n, title: season.title || `Season ${season.n}`, rk: String(season.rk), count: season.count },
      room: { id: roomRes.room.id, name: roomRes.room.name || roomRes.room.id },
      call: { rk: String(season.rk), room: roomRes.room.id },
    };
  }

  async function run(b, { dry } = {}) {
    const plan = await resolveBinding(b);
    const label = (b && (b.name || b.id)) || 'button';
    if (plan.error) {
      log.warn && log.warn(`[buttons] ${label}: ${plan.error}`);
      return plan;
    }
    const dryNow = dry === true || dryEnabled();
    let lumaPlan = null;
    if (dryNow && luma && typeof luma.shufflePlan === 'function') {
      const planned = await luma.shufflePlan(plan.call);
      lumaPlan = planned && planned.j && planned.j.ok ? planned.j : null;
    }
    const msg = `[buttons] ${label}: shuffle ${plan.show.title} ${plan.season.title} (rk ${plan.call.rk}) -> ${plan.room.name} (${plan.call.room})${dryNow ? ' [dry-run]' : ''}`;
    log.log && log.log(msg);
    if (dryNow && lumaPlan) {
      log.log && log.log(`[buttons] ${label}: would POST ${lumaPlan.playqueue.path} ${JSON.stringify(lumaPlan.playqueue.body)} then POST ${lumaPlan.play.path} ${JSON.stringify(lumaPlan.play.body)}`);
    }
    if (dryNow) return { ...plan, dryRun: true, ok: true, luma: lumaPlan };
    if (!luma || typeof luma.shuffle !== 'function') {
      const error = 'Luma shuffle is not available';
      log.warn && log.warn(`[buttons] ${label}: ${error}`);
      return { ...plan, error };
    }
    const r = await luma.shuffle(plan.call);
    if (!r || r.status !== 200) {
      const error = (r && r.j && (r.j.error || r.j.message)) || `Couldn't shuffle in ${plan.room.name}`;
      log.warn && log.warn(`[buttons] ${label}: ${error}`);
      return { ...plan, error, result: r };
    }
    return { ...plan, ok: true, result: r };
  }

  async function onEvent(ev) {
    if (!ev) return;
    const typ = ev.event_type || (ev.data && ev.data.command ? 'zha_event' : '');
    if (typ && typ !== 'zha_event') return;
    const press = pressOf(ev);
    if (!press) return;
    const b = bindings().find((x) => bindingMatches(x, ev) && (x.press || 'short') === press);
    if (!b) return;
    const key = b.id || b.deviceId || b.deviceIeee;
    const label = b.name || b.id || 'button';
    const now = nowFn();
    if (now - (last.get(key) || 0) < debounceMs) {
      log.log && log.log(`[buttons] ${label}: ignored duplicate press`);
      return;
    }
    last.set(key, now);
    if (inflight.has(key)) {
      log.log && log.log(`[buttons] ${label}: ignored, shuffle already starting`);
      return;
    }
    const left = cooldownLeft(key, b);
    if (left > 0) {
      log.log && log.log(`[buttons] ${label}: ignored, cooldown ${Math.ceil(left / 1000)}s left`);
      return;
    }
    inflight.add(key);
    let failed = true;
    try {
      const result = await run(b);
      failed = !result || result.ok !== true || !!result.error;
    } catch (e) {
      log.warn && log.warn(`[buttons] ${label}: ${e && e.message ? e.message : e}`);
      failed = true;
    } finally {
      cooldownUntil.set(key, { at: nowFn(), failed });
      inflight.delete(key);
    }
  }

  async function subscribe() {
    if (stopped || !ha || typeof ha.subscribe !== 'function') return;
    if (subId != null && typeof ha.unsubscribe === 'function') {
      try { await ha.unsubscribe(subId); } catch { /* already gone */ }
      subId = null;
      subscribed = false;
    }
    try {
      subId = await ha.subscribe({ type: 'subscribe_events', event_type: 'zha_event' }, {
        onEvent,
        onClose() { subscribed = false; subId = null; },
      });
      subscribed = true;
      const n = bindings().filter((x) => x.enabled !== false).length;
      log.log && log.log(`[buttons] listening for zha_event (${n} binding${n === 1 ? '' : 's'})`);
    } catch (e) {
      subscribed = false;
      subId = null;
      log.warn && log.warn(`[buttons] could not subscribe to zha_event: ${e && e.message ? e.message : e}`);
    }
  }

  function start() {
    if (!stopped) return;
    stopped = false;
    if (!ha || typeof ha.on !== 'function') return;
    onReady = () => { subscribe(); };
    ha.on('ready', onReady);
    if (ha.connected) subscribe();
  }

  function stop() {
    stopped = true;
    subscribed = false;
    if (onReady && ha && typeof ha.off === 'function') {
      try { ha.off('ready', onReady); } catch { /* already removed */ }
    }
    onReady = null;
    if (subId != null && ha && typeof ha.unsubscribe === 'function') {
      const id = subId;
      subId = null;
      return Promise.resolve(ha.unsubscribe(id)).catch(() => {});
    }
    subId = null;
  }

  async function dryRun(id) {
    const list = bindings();
    const b = id ? list.find((x) => x.id === id) : list[0];
    if (!b) return { error: 'Unknown button' };
    return run(b, { dry: true });
  }

  return {
    start,
    stop,
    handleEvent: onEvent,
    resolve: resolveBinding,
    run,
    dryRun,
    status() { return { subscribed, bindings: bindings().length, dryRun: dryEnabled() }; },
  };
}

module.exports = { createButtons, pressOf, bindingMatches, pickShow, pickSeason, resolveRoom };
