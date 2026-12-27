// v2.9.247: Settings > Calendar. Step 1 is Google sign-in for this house (a client ID and secret from the family's own Google Cloud
// project, entered once; the secret is never shown again). Step 2 is the family's Google accounts: add one per person, name them, give
// each a color and pick which of their calendars show on the tablet. Last, the calendar new events go on unless another is picked.
// Sign-in opens Google in this browser and comes back here (?calendar=connected|cancelled|expired|scopes|norefresh|error).
import { esc } from './util.js';

const PALETTE = ['#5B9BF0', '#F07A8C', '#5CC98F', '#F2B547', '#A584F0', '#4CC4D4', '#F08A4B', '#9AA7B8'];
let cal = null; // GET /api/calendar, or 'err'
let msg = ''; let msgErr = false;
let editClient = false;
let openAcct = ''; // the account whose calendars are opened out
let colorFor = ''; // 'a:<acct>' or 'c:<acct>/<calendar id>': its swatches are open
let repaint = () => {};
let busy = false;

const RETURN = {
  connected: ['Account added', false], cancelled: ['Sign-in was cancelled', true], expired: ['That sign-in took too long; try again', true],
  scopes: ['Allow SmartHome to see and edit your calendars, then try again', true], norefresh: ['Google did not keep the sign-in; remove SmartHome at myaccount.google.com/permissions and try again', true],
  error: ['Google sign-in did not finish', true],
};

async function call(method, url, body) {
  const r = await fetch(url, { method, credentials: 'same-origin', cache: 'no-store', ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  if (r.status === 401) { location.replace(`/pin.html?next=${encodeURIComponent('/settings')}`); throw new Error('pin'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'failed'), { j });
  return j;
}
function load() {
  call('GET', '/api/calendar').then((j) => { cal = j; }).catch(() => { cal = 'err'; }).finally(() => repaint());
}
function say(text, err = false) { msg = text; msgErr = err; repaint(); }

export function initCalendarSettings(paint) {
  repaint = () => { if ((location.hash || '').slice(1) === 'calendar') paint(); };
  const q = new URLSearchParams(location.search);
  const back = q.get('calendar');
  if (back) {
    const [t, e] = RETURN[back] || RETURN.error; msg = t; msgErr = e;
    q.delete('calendar');
    history.replaceState(null, '', `${location.pathname}${q.toString() ? `?${q}` : ''}#calendar`);
  }
}

const swatches = (cur, attrs, extra = '') => `<div class="cal-sw">${PALETTE.map((c) => `<button type="button" class="cal-swb${c.toLowerCase() === String(cur).toLowerCase() ? ' on' : ''}" style="--c:${c}" ${attrs} data-v="${c}" aria-label="Color ${c}"></button>`).join('')}${extra}</div>`;
const sw = (on, attrs) => `<label class="sw"><input type="checkbox" role="switch"${on ? ' checked' : ''}${attrs}></label>`; // as settings.js draws it

function clientCard() {
  const set = cal.clientId && cal.hasSecret;
  if (set && !editClient) {
    return `<section class="card"><h2>Google sign-in</h2><div class="row"><span class="lab">Set up<span class="sub cal-mono">${esc(cal.clientId)}</span></span><button type="button" class="pill" data-cal-client-edit>Change</button></div></section>`;
  }
  return `<section class="card"><h2>Google sign-in</h2>
    <div class="cal-steps">
      <p>Once for the house: make a free Google Cloud project so SmartHome can ask Google for your calendars.</p>
      <ol>
        <li>At <b>console.cloud.google.com</b>, create a project (any name, e.g. “Bosley SmartHome”).</li>
        <li>Under <b>APIs &amp; Services → Library</b>, turn on the <b>Google Calendar API</b>.</li>
        <li>Under <b>Google Auth Platform</b> (the OAuth consent screen), choose <b>External</b>, fill in the app name and your email, then under <b>Audience</b> press <b>Publish app</b> so sign-ins don't expire after 7 days. Google will say the app isn't verified; that's fine for your own family.</li>
        <li>Under <b>Clients</b>, create a client of type <b>Web application</b> and add this <b>Authorized redirect URI</b>:
          <div class="cal-uri"><code data-cal-uri>${esc(cal.redirectUri || '')}</code><button type="button" class="pill" data-cal-copy>Copy</button></div></li>
        <li>Paste the client ID and client secret here.</li>
      </ol>
    </div>
    <div class="row"><span class="lab">Client ID</span><input class="txt key cal-key" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" maxlength="200" value="${esc(cal.clientId || '')}" placeholder="…apps.googleusercontent.com" data-cal-id aria-label="Client ID"></div>
    <div class="row"><span class="lab">Client secret</span><input class="txt key cal-key" type="password" autocomplete="off" spellcheck="false" maxlength="200" value="" placeholder="${cal.hasSecret ? 'Saved (leave empty to keep)' : 'GOCSPX-…'}" data-cal-secret aria-label="Client secret"></div>
    <div class="row"><span class="lab"></span>${set ? '<button type="button" class="pill" data-cal-client-cancel>Cancel</button>' : ''}<button type="button" class="pill cal-primary" data-cal-client-save>Save</button></div>
  </section>`;
}

function acctRow(a) {
  const open = openAcct === a.id;
  const shown = a.calendars.filter((c) => c.on).length;
  const head = `<div class="row cal-acct">
      <button type="button" class="cal-dot" style="--c:${esc(a.color)}" data-cal-color="a:${esc(a.id)}" aria-label="${esc(a.name)} color"></button>
      <span class="lab"><input class="txt name" type="text" maxlength="40" value="${esc(a.name)}" data-cal-name="${esc(a.id)}" aria-label="Name for ${esc(a.email)}"><span class="sub">${esc(a.email)}${a.broken ? ' · <b class="cal-warn">Needs to sign in again</b>' : ` · ${shown} of ${a.calendars.length} calendars shown`}</span></span>
      ${a.broken ? '<button type="button" class="pill cal-primary" data-cal-add>Sign in again</button>' : `<button type="button" class="pill" data-cal-open="${esc(a.id)}">${open ? 'Done' : 'Calendars'}</button>`}
      <button type="button" class="pill" data-cal-remove="${esc(a.id)}">Remove</button>
    </div>`;
  const colors = colorFor === `a:${a.id}` ? `<div class="row cal-swrow">${swatches(a.color, `data-cal-acolor="${esc(a.id)}"`)}</div>` : '';
  const cals = open ? a.calendars.map((c) => {
    const cid = c.key.slice(a.id.length + 1);
    const ck = `c:${c.key}`;
    return `<div class="row cal-crow"><button type="button" class="cal-dot sm" style="--c:${esc(c.color)}" data-cal-color="${esc(ck)}" aria-label="${esc(c.summary)} color"></button>
        <span class="lab">${esc(c.summary)}<span class="sub">${[c.primary ? `${esc(a.name)}'s own calendar` : '', c.writable ? 'Can add events' : 'View only'].filter(Boolean).join(' · ')}</span></span>
        ${sw(c.on, ` data-cal-show="${esc(a.id)}" data-cid="${esc(cid)}" aria-label="Show ${esc(c.summary)}"`)}</div>`
      + (colorFor === ck ? `<div class="row cal-swrow">${swatches(c.color, `data-cal-ccolor="${esc(a.id)}" data-cid="${esc(cid)}"`, c.primary ? '' : `<button type="button" class="pill sm" data-cal-ccolor="${esc(a.id)}" data-cid="${esc(cid)}" data-v="">Google's color</button>`)}</div>` : '');
  }).join('') || '<p class="empty">No calendars on this account</p>' : '';
  return head + colors + cals;
}

export function renderCalendarSettings() {
  if (!cal) { load(); return '<section class="card"><p class="empty">Loading…</p></section>'; }
  if (cal === 'err') return '<section class="card"><p class="empty">Couldn\'t load the calendar settings</p></section>';
  const note = msg ? `<p class="cal-msg${msgErr ? ' err' : ''}" aria-live="polite">${esc(msg)}</p>` : '';
  if (!cal.redirectUri) return `${note}<section class="card"><p class="empty">The server has no public address for Google to return to</p></section>`;
  const accts = cal.configured ? `<section class="card"><h2>Family accounts</h2>
      ${cal.accounts.length ? cal.accounts.map(acctRow).join('') : '<p class="empty">No Google accounts yet. Add one for each person whose calendar should be on the tablet.</p>'}
      <div class="row"><span class="lab"><span class="sub">Sign-in opens Google in this browser. Do it on a phone or computer: Google doesn't allow sign-in inside the tablet's kiosk browser.</span></span>${cal.accounts.length ? '<button type="button" class="pill" data-cal-refresh>Refresh calendars</button>' : ''}<button type="button" class="pill cal-primary" data-cal-add>Add Google account</button></div>
    </section>` : '';
  const w = cal.writable || [];
  const target = cal.configured && w.length ? `<section class="card"><h2>New events</h2><div class="row"><span class="lab">Put new events on<span class="sub">The tablet starts with this one; any shown calendar can be picked when adding</span></span>
      <select data-cal-target aria-label="Calendar for new events">${w.map((c) => `<option value="${esc(c.key)}"${c.key === cal.target ? ' selected' : ''}>${esc(c.primary ? `${c.person}` : `${c.summary} (${c.person})`)}</option>`).join('')}</select></div></section>` : '';
  return note + clientCard() + accts + target;
}

async function act(fn) {
  if (busy) return; busy = true;
  try { const j = await fn(); if (j && j.accounts) cal = j; } catch (e) { if (e.message !== 'pin') say((e.j && e.j.error) || 'That didn\'t work', true); } finally { busy = false; repaint(); }
}

document.addEventListener('click', (e) => {
  const t = e.target.closest && e.target.closest('[data-cal-client-edit],[data-cal-client-cancel],[data-cal-client-save],[data-cal-copy],[data-cal-add],[data-cal-refresh],[data-cal-open],[data-cal-remove],[data-cal-color],[data-cal-acolor],[data-cal-ccolor]');
  if (!t || !cal || cal === 'err') return;
  const d = t.dataset;
  if (d.calClientEdit !== undefined) { editClient = true; repaint(); return; }
  if (d.calClientCancel !== undefined) { editClient = false; repaint(); return; }
  if (d.calCopy !== undefined) { navigator.clipboard?.writeText(cal.redirectUri).then(() => { t.textContent = 'Copied'; }).catch(() => {}); return; }
  if (d.calClientSave !== undefined) {
    const clientId = (document.querySelector('[data-cal-id]') || {}).value || ''; const clientSecret = (document.querySelector('[data-cal-secret]') || {}).value || '';
    act(async () => { const j = await call('PUT', '/api/calendar/client', { clientId: clientId.trim(), clientSecret: clientSecret.trim() }); editClient = false; msg = 'Saved. Now add the family\'s Google accounts.'; msgErr = false; return j; });
    return;
  }
  if (d.calAdd !== undefined) {
    if (busy) return; busy = true; t.disabled = true;
    call('POST', '/api/calendar/connect', {}).then((j) => { if (/^https:\/\/accounts\.google\.com\//.test(j.url || '') || /^http:\/\/127\.0\.0\.1:\d+\/auth\?/.test(j.url || '')) location.assign(j.url); else throw new Error('bad url'); })
      .catch((err) => { if (err.message !== 'pin') say((err.j && err.j.error) || 'Couldn\'t start Google sign-in', true); }).finally(() => { busy = false; t.disabled = false; });
    return;
  }
  if (d.calRefresh !== undefined) { act(() => call('POST', '/api/calendar/refresh')); return; }
  if (d.calOpen !== undefined) { openAcct = openAcct === d.calOpen ? '' : d.calOpen; colorFor = ''; repaint(); return; }
  if (d.calRemove !== undefined) {
    const a = cal.accounts.find((x) => x.id === d.calRemove);
    if (!a || !confirm(`Remove ${a.name} (${a.email}) from the calendar? Their events stay in Google.`)) return;
    act(() => call('DELETE', `/api/calendar/accounts/${a.id}`)); return;
  }
  if (d.calColor !== undefined) { colorFor = colorFor === d.calColor ? '' : d.calColor; repaint(); return; }
  if (d.calAcolor !== undefined) { colorFor = ''; act(() => call('PATCH', `/api/calendar/accounts/${d.calAcolor}`, { color: d.v })); return; }
  if (d.calCcolor !== undefined) {
    colorFor = '';
    const v = d.v ? d.v : null;
    act(() => call('PATCH', `/api/calendar/accounts/${d.calCcolor}`, { calendars: { [d.cid]: { color: v } } })); return;
  }
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (!cal || cal === 'err' || !t.matches) return;
  if (t.matches('[data-cal-name]')) { const v = t.value.trim(); if (v) act(() => call('PATCH', `/api/calendar/accounts/${t.dataset.calName}`, { name: v })); return; }
  if (t.matches('[data-cal-show]')) { act(() => call('PATCH', `/api/calendar/accounts/${t.dataset.calShow}`, { calendars: { [t.dataset.cid]: { on: t.checked } } })); return; }
  if (t.matches('[data-cal-target]')) act(() => call('POST', '/api/calendar/target', { cal: t.value }));
});
