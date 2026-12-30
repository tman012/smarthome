'use strict';
// Is a request that came through the tunnel from the house's own Wi-Fi? The phone app is opened at its public address even at home (an
// iPhone gives a page the microphone only over HTTPS), so the phone's internet address is compared with the house's. That one is asked of
// our own public address (Cloudflare answers /cdn-cgi/trace there itself), and kept for ten minutes. Not known: not home.
const KEEP = 10 * 60e3;

module.exports = function createHouse({ host = '', gate, fetchImpl = fetch } = {}) {
  let known = { at: 0, ip: '' };
  let asking = null;
  const key = (ip) => gate.clientIp({ headers: { 'cf-connecting-ip': ip } }); // an IPv6 address by its network, as a home has many
  async function ask() {
    try {
      const r = await fetchImpl(`https://${host}/cdn-cgi/trace`, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
      const m = r.ok && /^ip=([0-9a-fA-F.:]{3,45})$/m.exec(await r.text());
      if (m) known = { at: Date.now(), ip: key(m[1]) };
    } catch { /* asked again next time */ }
  }
  return async function isHome(req) {
    if (!gate.isRemote(req)) return true;
    if (!host || !req.headers['cf-connecting-ip']) return false;
    if (Date.now() - known.at > KEEP) { asking = asking || ask().finally(() => { asking = null; }); await asking; }
    return Date.now() - known.at <= KEEP && gate.clientIp(req) === known.ip;
  };
};
