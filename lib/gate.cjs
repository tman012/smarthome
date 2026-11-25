'use strict';
// Remote PIN gate (shared by sports-hub and the P1S bridge).
// Only requests that arrive through the Cloudflare tunnel are gated: Host is one of the
// public hostnames, or Cloudflare's Cf-Connecting-IP / CF-Ray headers are present.
// LAN requests (Host 192.168.1.62:..., no CF headers) pass untouched.
// Sessions: stateless HMAC-signed cookie "<exp>.<nonce>.<sig>", 30 days, renewed at most daily.
// The HMAC key is derived from REMOTE_SECRET + the PIN, so changing either logs every device out.
// The PIN itself is never logged.
const crypto = require('crypto');

const DAY = 864e5;
const HOUR = 3600e3;

module.exports = function createGate(opts = {}) {
  const pin = String(opts.pin || '');
  const enabled = /^\d{4}$/.test(pin);
  const secret = opts.secret && String(opts.secret).length >= 16 ? String(opts.secret) : crypto.randomBytes(32).toString('hex');
  if (!opts.secret) console.warn('[pin] REMOTE_SECRET not set: sessions will not survive a restart');
  if (!enabled) console.warn('[pin] REMOTE_PIN missing or not 4 digits: remote access is DISABLED (fail closed)');
  const hosts = (opts.hosts || []).map((h) => String(h).toLowerCase());
  const cookieName = opts.cookieName || 'remote_session';
  const TTL = opts.ttlMs || 30 * DAY;
  const key = crypto.createHmac('sha256', secret).update('pin-gate-v1:' + pin).digest();
  const pinHash = crypto.createHash('sha256').update('pin:' + pin).digest();

  // brute-force limits
  const IP_MAX = 5;                 // wrong tries per IP before a lock
  const IP_LOCK = 15 * 60e3;        // first lock 15 min, then 30, 60 ... (doubles)
  const IP_LOCK_MAX = 24 * HOUR;
  const GLOBAL_MAX = 20;            // wrong tries per rolling hour (all IPs together)
  const GLOBAL_LOCK = HOUR;         // first global lock 1 h, then 2, 4 ... (doubles)
  const GLOBAL_LOCK_MAX = 24 * HOUR;
  const QUIET_RESET = 24 * HOUR;    // escalation level resets after a day without locks
  const ips = new Map();            // ip -> { fails, lockUntil, level, lastLock }
  let globalFails = [];             // timestamps of wrong tries in the last hour
  const glob = { lockUntil: 0, level: 0, lastLock: 0 };

  const hostOf = (req) => String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  function isRemote(req) {
    return hosts.includes(hostOf(req)) || !!req.headers['cf-connecting-ip'] || !!req.headers['cf-ray'];
  }
  // Rate-limit key: IPv4 as-is; IPv6 by /64 prefix (one subscriber usually owns a whole /64, so
  // rotating addresses inside it must not reset the per-IP counter).
  function ipKey(raw) {
    let ip = String(raw || '?').trim().toLowerCase().slice(0, 64);
    if (ip.startsWith('::ffff:') && ip.includes('.')) return ip.slice(7);
    if (!ip.includes(':')) return ip;
    const [h, t = ''] = ip.split('::');
    const head = h ? h.split(':') : []; const tail = ip.includes('::') ? (t ? t.split(':') : []) : [];
    const full = ip.includes('::') ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
    return full.slice(0, 4).map((x) => (x || '0').replace(/^0+(?=.)/, '')).join(':') + '::/64';
  }
  function clientIp(req) {
    return ipKey(req.headers['cf-connecting-ip'] || (req.socket && req.socket.remoteAddress));
  }
  function cookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('='); if (i < 1) continue;
      out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    return out;
  }
  const sign = (exp, nonce) => crypto.createHmac('sha256', key).update(exp + '.' + nonce).digest('base64url');
  function issue() {
    const exp = Date.now() + TTL;
    const nonce = crypto.randomBytes(18).toString('base64url');
    return { value: exp + '.' + nonce + '.' + sign(exp, nonce), exp };
  }
  const cookieHeader = (value, maxAgeSec) => `${cookieName}=${value}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Lax`;
  // -> { exp } when the request carries a valid session, else null
  function check(req) {
    if (!enabled) return null;
    const v = cookies(req)[cookieName]; if (!v) return null;
    const parts = v.split('.'); if (parts.length !== 3) return null;
    const exp = Number(parts[0]); if (!Number.isFinite(exp) || exp < Date.now()) return null;
    const want = Buffer.from(sign(parts[0], parts[1])); const got = Buffer.from(parts[2]);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    return { exp };
  }
  // sliding renewal: re-issue at most once a day -> returns a Set-Cookie value or null
  function renewal(st) {
    if (!st || st.exp - Date.now() > TTL - DAY) return null;
    return cookieHeader(issue().value, Math.round(TTL / 1000));
  }
  function pinMatches(tryPin) {
    const h = crypto.createHash('sha256').update('pin:' + String(tryPin)).digest();
    return crypto.timingSafeEqual(h, pinHash) && enabled;
  }
  const mins = (ms) => Math.max(1, Math.ceil(ms / 60e3));
  // -> { status, body, setCookie? }
  function login(req, tryPin) {
    const now = Date.now(); const ip = clientIp(req);
    if (!enabled) return { status: 503, body: { ok: false, error: 'Remote access is not configured.' } };
    globalFails = globalFails.filter((t) => now - t < HOUR);
    if (glob.lockUntil > now) return { status: 429, body: { ok: false, locked: true, retryAfter: Math.ceil((glob.lockUntil - now) / 1000), error: `Too many attempts. Try again in ${mins(glob.lockUntil - now)} min.` } };
    let s = ips.get(ip);
    if (!s) { s = { fails: 0, lockUntil: 0, level: 0, lastLock: 0 }; ips.set(ip, s); }
    if (s.lockUntil > now) return { status: 429, body: { ok: false, locked: true, retryAfter: Math.ceil((s.lockUntil - now) / 1000), error: `Too many attempts. Try again in ${mins(s.lockUntil - now)} min.` } };
    if (!/^\d{4}$/.test(String(tryPin == null ? '' : tryPin))) return { status: 400, body: { ok: false, error: 'Enter 4 digits.' } };
    if (pinMatches(tryPin)) {
      s.fails = 0; if (s.lastLock && now - s.lastLock > QUIET_RESET) s.level = 0;
      const c = issue();
      console.log(`[pin] login ok ip=${ip} host=${hostOf(req)}`);
      return { status: 200, body: { ok: true }, setCookie: cookieHeader(c.value, Math.round(TTL / 1000)) };
    }
    s.fails += 1; globalFails.push(now);
    console.warn(`[pin] wrong PIN ip=${ip} host=${hostOf(req)} (${s.fails}/${IP_MAX}, ${globalFails.length}/${GLOBAL_MAX} this hour)`);
    let body = { ok: false, error: 'Wrong PIN', remaining: IP_MAX - s.fails }; let status = 401;
    if (s.fails >= IP_MAX) {
      if (s.lastLock && now - s.lastLock > QUIET_RESET) s.level = 0;
      const lock = Math.min(IP_LOCK * 2 ** s.level, IP_LOCK_MAX);
      s.lockUntil = now + lock; s.lastLock = now; s.level += 1; s.fails = 0;
      console.warn(`[pin] LOCK ip=${ip} for ${mins(lock)} min (level ${s.level})`);
      status = 429; body = { ok: false, locked: true, retryAfter: Math.ceil(lock / 1000), error: `Too many attempts. Try again in ${mins(lock)} min.` };
    }
    if (globalFails.length >= GLOBAL_MAX) {
      if (glob.lastLock && now - glob.lastLock > QUIET_RESET) glob.level = 0;
      const lock = Math.min(GLOBAL_LOCK * 2 ** glob.level, GLOBAL_LOCK_MAX);
      glob.lockUntil = now + lock; glob.lastLock = now; glob.level += 1; globalFails = [];
      console.warn(`[pin] GLOBAL LOCK for ${mins(lock)} min (level ${glob.level}); existing sessions keep working`);
      status = 429; body = { ok: false, locked: true, retryAfter: Math.ceil(lock / 1000), error: `Too many attempts. Try again in ${mins(lock)} min.` };
    }
    return { status, body };
  }
  function unlock() {
    ips.clear(); globalFails = []; glob.lockUntil = 0; glob.level = 0; glob.lastLock = 0;
    console.log('[pin] lockouts cleared (LAN request)');
  }
  function stats() {
    const now = Date.now();
    return {
      enabled, ipLocks: [...ips.values()].filter((s) => s.lockUntil > now).length,
      globalLocked: glob.lockUntil > now, failsThisHour: globalFails.filter((t) => now - t < HOUR).length,
      rules: { ipMax: IP_MAX, ipLockMin: IP_LOCK / 60e3, globalMaxPerHour: GLOBAL_MAX, globalLockMin: GLOBAL_LOCK / 60e3, escalation: 'doubles, max 24 h, resets after 24 h quiet' },
    };
  }
  return { enabled, isRemote, clientIp, check, renewal, login, unlock, stats, cookieName };
};
