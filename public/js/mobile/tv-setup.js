// v2.9.315: Add a TV to a room, from its A/V section: what kind of TV, what to turn on there, its address, and how it turns on. The same steps
// as Luma's own Add room; lib/tv-setup.js sends them. The room is only made once the TV connects, so it can be closed at any step before that.
import { esc } from '../util.js';
import { getJ } from './get-media.js';

const API = '/api/luma/tvsetup';
const KINDS = {
  android: { name: 'Android TV', small: 'Google TV, SHIELD, Chromecast', steps: ['Open <b>Settings</b> on the TV', 'Open <b>Developer options</b>', 'Turn on <b>Wireless debugging</b> or <b>USB debugging</b>'] },
  roku: { name: 'Roku TV', small: '', steps: ['Open <b>Settings</b> on the TV', 'Open <b>System</b>, then <b>Advanced system settings</b>', 'Open <b>Control by mobile apps</b> and set <b>Network access</b> to <b>Enabled</b>'] },
  kodi: { name: 'Kodi', small: '', steps: ['Open <b>Settings</b> in Kodi', 'Open <b>Services</b>, then <b>Control</b>', 'Turn on <b>Allow remote control via HTTP</b>'] },
};
const post = async (path, body) => {
  try {
    const r = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
    return await r.json();
  } catch { return { ok: false, error: 'Lost the connection. Check the room before you try again.' }; }
};
const field = (name, label, { value = '', mode = 'text', type = 'text' } = {}) => `<div class="m-field"><label for="ts-${name}">${label}</label><input class="m-input" id="ts-${name}" name="${name}" type="${type}" inputmode="${mode}" value="${esc(value)}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></div>`;
const pick = (name, label, list) => `<div class="m-field"><label for="ts-${name}">${label}</label><select class="m-select" id="ts-${name}" name="${name}"><option value="">Choose</option>${list.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></div>`;
const options = (list) => `<div class="px-opts">${list.map(([id, name, small]) => `<button type="button" data-ts="${id}"><span>${name}</span>${small ? `<small>${small}</small>` : ''}</button>`).join('')}</div>`;
const go = (label) => `<p class="ts-err" role="alert"></p><button type="submit" class="m-act-btn pri ts-go">${label}</button>`;

// done() runs when the room has its TV.
export async function addTv(room, ctx, done) {
  const start = await getJ(`${API}/start?room=${encodeURIComponent(room.key)}`).catch(() => null);
  if (!start || !start.ok) { ctx.toast('Couldn’t start. Try again.'); return; }
  if (!start.home) { ctx.toast('You can only add a TV from your home Wi-Fi.'); return; }
  const sheet = ctx.openSheet({ title: `Add a TV to ${room.name}`, html: '<form class="ts" novalidate></form>' });
  const form = sheet.body.querySelector('form');
  let kind = ''; let id = '';
  let onPick = () => {}; let onSend = () => {};
  const show = (html, { picked = () => {}, send = () => {} } = {}) => { form.innerHTML = html; onPick = picked; onSend = send; };
  const say = (text) => { const e = form.querySelector('.ts-err'); if (e) e.textContent = text || ''; };
  // One request at a time; the button says what is going on.
  const send = async (path, body, busy) => {
    const b = form.querySelector('.ts-go'); const label = b.textContent;
    say(''); b.disabled = true; b.textContent = busy;
    const r = await post(path, body);
    if (!form.isConnected) return r;
    b.disabled = false; b.textContent = label;
    if (!r.ok) say(r.error || 'That didn’t work. Try again.');
    return r;
  };
  const val = (n) => (form.elements[n] ? form.elements[n].value.trim() : '');

  const kinds = () => show(`<p class="ts-say">What kind of TV is it?</p>${options(Object.entries(KINDS).map(([k, x]) => [k, x.name, x.small]))}`, { picked: (k) => { kind = k; ready(); } });
  const ready = () => show(`<p class="ts-say">First, on the ${KINDS[kind].name === 'Kodi' ? 'TV' : KINDS[kind].name}:</p><ol class="ts-steps">${KINDS[kind].steps.map((s) => `<li>${s}</li>`).join('')}</ol>${go('It’s On')}`, { send: address });
  const address = () => show(`${field('host', 'IP address', { value: kind === 'android' ? start.host : '', mode: 'decimal' })}
    ${kind === 'android' ? `<details class="ts-more"><summary>The TV shows a pairing code</summary>${field('pairPort', 'Pairing port', { mode: 'numeric' })}${field('code', 'Pairing code', { mode: 'numeric' })}${field('port', 'Connect port', { mode: 'numeric' })}</details><p class="ts-say">Watch the TV. If it asks to allow debugging, choose <b>Allow</b>.</p>` : ''}
    ${kind === 'kodi' ? `${field('port', 'Port', { value: '8080', mode: 'numeric' })}${field('user', 'Username')}${field('pass', 'Password', { type: 'password' })}` : ''}${go('Connect')}`, { send: connect });
  const connect = async () => {
    const r = await send('/connect', { room: room.name, type: kind, host: val('host'), port: val('port'), pairPort: val('pairPort'), code: val('code'), user: val('user'), pass: form.elements.pass ? form.elements.pass.value : '' }, 'Connecting…');
    if (!r.ok) return;
    id = r.id;
    done(); // it can be played on from here, whatever is chosen next
    if (form.isConnected) power();
  };
  const power = () => show(`<p class="ts-say">Connected. How should ${esc(room.name)}’s TV turn on?</p>${options([['self', kind === 'kodi' ? 'I’ll turn it on myself' : 'On its own', ''], ['ha', 'Home Assistant scene', ''], ['harmony', 'Harmony', '']])}`, { picked: (k) => (k === 'self' ? finish() : k === 'ha' ? scene() : hub()) });
  const scene = async () => {
    show('<p class="ts-say">Loading scenes…</p>');
    const d = await getJ(`${API}/scenes`).catch(() => null);
    if (!form.isConnected) return;
    if (!d || !d.scenes || !d.scenes.length) { power(); ctx.toast(d && d.ok ? 'No scenes found' : 'Couldn’t load the scenes'); return; }
    show(`${pick('scene', 'Scene', d.scenes)}${go('Done')}`, { send: () => save({ wake: 'homeassistant', scene: val('scene') }) });
  };
  const hub = () => show(`${field('hub', 'Harmony Hub IP address', { mode: 'decimal' })}${go('Next')}`, { send: async () => {
    const ip = val('hub');
    const r = await send('/hub', { id, type: kind, hub: ip }, 'Asking the hub…');
    if (!r.ok || !form.isConnected) return;
    const names = (a) => a.map((x) => ({ id: x, name: x }));
    show(`${pick('activity', 'Activity', names(r.activities))}${pick('volume', 'Volume', names(r.devices))}${go('Done')}`, { send: () => save({ wake: 'harmony', hub: ip, activity: val('activity'), volume: val('volume') }) });
  } });
  const save = async (body) => { const r = await send('/power', { id, ...body }, 'Saving…'); if (r.ok) finish(); };
  const finish = () => { if (form.isConnected) ctx.closeSheet(); ctx.toast(`${room.name}’s TV is ready`); };

  form.addEventListener('click', (e) => { const b = e.target.closest('[data-ts]'); if (b) { ctx.haptic(6); onPick(b.dataset.ts); } });
  form.addEventListener('submit', (e) => { e.preventDefault(); if (form.querySelector('.ts-go:disabled')) return; ctx.haptic(8); onSend(); });
  kinds();
}
