// v2.9.277: the 3D printer's status, for the Cameras page and the 3D Printer page.
import { getJ } from './get-media.js';

export const API = '/api/p1s';
export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const online = (s) => !!(s && s.reachable !== false && s.connected);
export const getStatus = async () => { const s = await getJ(`${API}/status`).catch(() => null); return s && s.ok ? s : null; };

// What every part draws from a status.
export function view(s) {
  const on = online(s);
  const state = on ? (s.state || 'Idle') : 'Offline';
  const active = on && !!s.active;
  const tone = state === 'Printing' || state === 'Preparing' ? 'green' : state === 'Paused' ? 'orange' : state === 'Failed' ? 'red' : 'dim';
  return { on, state, active, tone, label: active && s.stage ? s.stage : state, pct: Math.min(100, Math.max(0, Math.round((s && num(s.percent)) || 0))),
    job: active || (on && (state === 'Finished' || state === 'Failed') && !!s.printName) };
}
