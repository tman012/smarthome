'use strict';
// v2.9.324: Web Push from this server (RFC 8291 and 8292) with Node's own crypto: a key pair, a message only that phone can read, and
// the send. SmartHome's reminders use it. Luma and the 3D printer send theirs with keys of their own.
const crypto = require('crypto');

// Only a browser maker's own push service: this server posts to the address a phone gives it.
const PUSH_HOST = /^(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
const pushEndpoint = (e) => { try { const u = new URL(e); return typeof e === 'string' && e.length < 1000 && u.protocol === 'https:' && !u.port && !u.username && PUSH_HOST.test(u.hostname); } catch { return false; } };
const pushKeys = (k) => !!k && /^[\w-]{80,100}=*$/.test(k.p256dh || '') && /^[\w-]{16,40}=*$/.test(k.auth || '');

const b64u = (b) => Buffer.from(b).toString('base64url');
const hkdf = (ikm, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, n));

function createKeys() {
  const e = crypto.createECDH('prime256v1');
  e.generateKeys();
  return { pub: b64u(e.getPublicKey()), priv: b64u(e.getPrivateKey()).padStart(43, 'A') };
}

function encrypt(text, keys) {
  const ua = Buffer.from(keys.p256dh, 'base64url');
  const e = crypto.createECDH('prime256v1');
  const pub = e.generateKeys();
  const ikm = hkdf(e.computeSecret(ua), Buffer.from(keys.auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), ua, pub]), 32);
  const salt = crypto.randomBytes(16);
  const c = crypto.createCipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12));
  const head = Buffer.alloc(5);
  head.writeUInt32BE(4096, 0);
  head[4] = pub.length;
  return Buffer.concat([salt, head, pub, c.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), c.final(), c.getAuthTag()]);
}

function authorization(endpoint, { pub, priv }, now = Date.now()) {
  const p = Buffer.from(pub, 'base64url');
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64u(p.subarray(1, 33)), y: b64u(p.subarray(33)), d: priv } });
  const part = (o) => b64u(JSON.stringify(o));
  const head = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'mailto:admin@example.com' })}`;
  return `vapid t=${head}.${b64u(crypto.sign('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' }))}, k=${pub}`;
}

// -> { ok, gone, status }. gone: the phone dropped this sign-up, so it can never work again.
async function send(sub, message, vapid, { fetchImpl = fetch, ttl = 1800 } = {}) {
  try {
    const r = await fetchImpl(sub.endpoint, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000), body: encrypt(JSON.stringify(message), sub.keys),
      headers: { Authorization: authorization(sub.endpoint, vapid), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: 'high' },
    });
    return { ok: r.ok, gone: r.status === 404 || r.status === 410, status: r.status };
  } catch { return { ok: false, gone: false, status: 0 }; }
}

module.exports = { createKeys, encrypt, authorization, send, pushEndpoint, pushKeys };
