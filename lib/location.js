'use strict';
// Where the house is, for the Weather screen's quiet "City, ST" line. Home Assistant's config location_name when it is a real
// place name; when it is the generic "Home", the home coordinates are reverse-geocoded once (OpenStreetMap Nominatim, no key,
// rounded to ~1 km) and the answer is kept on disk, so this asks the network again only if the home coordinates change.
const fs = require('fs');
const path = require('path');

const GENERIC = /^(home|my home|house|my house|ha|home assistant|default)$/i;
const UA = 'SmartHome-Weather/2.9 (private home dashboard)';
const RETRY_MS = 6 * 60 * 60 * 1000;
const NOMINATIM = 'https://nominatim.openstreetmap.org/reverse';

const round2 = (n) => Math.round(Number(n) * 100) / 100;
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60);

// Nominatim address -> "Manchester, MD" (US) or "Paris, Île-de-France" elsewhere.
function formatAddress(a) {
  if (!a || typeof a !== 'object') return '';
  const place = a.city || a.town || a.village || a.hamlet || a.suburb || a.municipality || a.county || '';
  let region = '';
  const iso = typeof a['ISO3166-2-lvl4'] === 'string' ? a['ISO3166-2-lvl4'] : '';
  if (/^US-[A-Z]{2}$/.test(iso)) region = iso.slice(3);
  else region = a.state || a.region || a.country || '';
  return clean([place, region].filter(Boolean).join(', '));
}

function createLocation(opts = {}) {
  const ha = opts.ha;
  const log = opts.log || console;
  const doFetch = opts.fetch || globalThis.fetch;
  const file = opts.dataDir ? path.join(opts.dataDir, 'weather-location.json') : '';
  let value = null; // { name, lat, lon }
  let tried = 0;
  let inflight = null;

  const warn = (m) => { try { (log.warn || log.log).call(log, `[location] ${ha && ha.redact ? ha.redact(String(m)) : m}`); } catch { /* logging must not break a request */ } };

  function readDisk() {
    try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j.name === 'string' ? j : null; } catch { return null; }
  }
  function writeDisk(v) {
    if (!file) return;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)); } catch (e) { warn(`not saved: ${e.code || e.message}`); }
  }

  async function haConfig() {
    const res = await ha.fetchPath('/api/config');
    if (!res || !res.ok) { if (res) await res.arrayBuffer().catch(() => null); return null; }
    const c = await res.json().catch(() => null);
    return c && typeof c === 'object' ? c : null;
  }

  async function geocode(lat, lon) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), 6000) : null;
    try {
      const url = `${NOMINATIM}?format=jsonv2&zoom=12&addressdetails=1&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`;
      const res = await doFetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: ctl ? ctl.signal : undefined });
      if (!res.ok) throw new Error(`geocoder ${res.status}`);
      const j = await res.json();
      return formatAddress(j && j.address);
    } finally { if (timer) clearTimeout(timer); }
  }

  async function resolve() {
    const cfg = ha ? await haConfig() : null;
    if (!cfg) return null;
    const named = clean(cfg.location_name);
    if (named && !GENERIC.test(named)) return { name: named, lat: null, lon: null };
    const lat = round2(cfg.latitude); const lon = round2(cfg.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return named && !GENERIC.test(named) ? { name: named } : null;
    const disk = readDisk();
    if (disk && disk.lat === lat && disk.lon === lon && disk.name) return disk;
    const name = await geocode(lat, lon);
    if (!name) return null;
    const v = { name, lat, lon };
    writeDisk(v);
    return v;
  }

  // -> 'City, ST' or ''. Resolved once; a failure is retried at most every 6 hours.
  function get() {
    if (value) return Promise.resolve(value.name);
    if (inflight) return inflight;
    if (tried && Date.now() - tried < RETRY_MS) return Promise.resolve('');
    tried = Date.now();
    inflight = resolve().then((v) => { if (v && v.name) value = v; return value ? value.name : ''; })
      .catch((e) => { warn(`lookup failed: ${e && e.message}`); return ''; })
      .finally(() => { inflight = null; });
    return inflight;
  }

  return { get, peek: () => (value ? value.name : '') };
}

module.exports = { createLocation, formatAddress, GENERIC };
