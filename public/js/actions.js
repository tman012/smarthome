import { call } from './store.js';

const lastBri = new Map();
const lastMode = new Map();
const MODE_KEY = 'sh.mode.';

const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } };

// Remembers what a device was last set to, so turning it back on can show the right value at once.
export function remember(v) {
  if (v.pending) return;
  if (v.domain === 'light' && v.state === 'on' && v.attrs.brightness) lastBri.set(v.id, v.attrs.brightness);
  if (v.domain === 'climate' && v.state !== 'off' && v.state !== 'unavailable' && v.state !== 'unknown' && lastMode.get(v.id) !== v.state) {
    lastMode.set(v.id, v.state);
    write(MODE_KEY + v.id, v.state);
  }
}

function climateOnMode(v) {
  const modes = (v.attrs.hvac_modes || []).filter((m) => m !== 'off');
  const mem = lastMode.get(v.id) || read(MODE_KEY + v.id);
  if (mem && mem !== 'off' && (!modes.length || modes.includes(mem))) return mem;
  return ['heat', 'heat_cool', 'auto', 'cool'].find((m) => modes.includes(m)) || modes[0] || 'heat';
}

export function toggle(v) {
  const on = v.state === 'on';
  const id = v.id;
  switch (v.domain) {
    case 'light':
      if (on) return call(id, 'light', 'turn_off', {}, { state: 'off' });
      return call(id, 'light', 'turn_on', {}, {
        state: 'on', attrs: v.attrs.caps && v.attrs.caps.dim ? { brightness: lastBri.get(id) || v.attrs.brightness || 255 } : {},
      });
    case 'fan':
      return call(id, 'fan', on ? 'turn_off' : 'turn_on', {}, { state: on ? 'off' : 'on' });
    case 'switch': case 'input_boolean':
      return call(id, v.domain, on ? 'turn_off' : 'turn_on', {}, { state: on ? 'off' : 'on' });
    case 'climate': {
      const mode = v.state === 'off' ? climateOnMode(v) : 'off';
      return call(id, 'climate', 'set_hvac_mode', { hvac_mode: mode }, { state: mode });
    }
    case 'cover': {
      const closed = v.state === 'closed' || v.state === 'closing';
      return call(id, 'cover', closed ? 'open_cover' : 'close_cover', {}, { state: closed ? 'opening' : 'closing' });
    }
    case 'lock': {
      const locked = v.state === 'locked' || v.state === 'locking';
      return call(id, 'lock', locked ? 'unlock' : 'lock', {}, { state: locked ? 'unlocking' : 'locking' });
    }
    case 'media_player': {
      const caps = v.attrs.caps || {};
      if (v.state === 'playing' && caps.pause) return call(id, 'media_player', 'media_pause', {}, { state: 'paused' });
      if (v.state === 'paused' && caps.pause) return call(id, 'media_player', 'media_play', {}, { state: 'playing' });
      if (caps.power && v.state === 'off') return call(id, 'media_player', 'turn_on', {}, { state: 'idle' });
      if (caps.power && v.state !== 'unavailable') return call(id, 'media_player', 'turn_off', {}, { state: 'off' });
      return null;
    }
    default:
      return null;
  }
}

// Power only: what the switch in a device popup does. A media player is turned on or off, never paused.
export function power(v) {
  if (v.domain !== 'media_player') return toggle(v);
  const caps = v.attrs.caps || {};
  if (!caps.power || v.state === 'unavailable') return null;
  return v.state === 'off' ? call(v.id, 'media_player', 'turn_on', {}, { state: 'idle' }) : call(v.id, 'media_player', 'turn_off', {}, { state: 'off' });
}
