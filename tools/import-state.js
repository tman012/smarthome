'use strict';
// Turns a saved /api/state snapshot into the committed HA_MOCK fixture (lib/fixtures/state.json),
// scrubbing account names, LAN addresses and Wi-Fi identifiers.
//   node tools/import-state.js path/to/state.json
const fs = require('fs');
const path = require('path');

const src = process.argv[2];
if (!src) { console.error('usage: node tools/import-state.js <state.json>'); process.exit(2); }

const ips = new Map();
const ip = (m) => {
  if (!ips.has(m)) ips.set(m, `192.0.2.${ips.size + 1}`);
  return ips.get(m);
};

const scrub = (text) => text
  .replace(/tbosley02@gmail\.com/g, 'owner@example.com')
  .replace(/tbosley02_gmail_com/g, 'owner_example_com')
  .replace(/tbosley02/g, 'owner')
  .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, ip)
  .replace(/192_168_(\d+)_(\d+)/g, '192_0_2_$1$2')
  .replace(/\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b/gi, '00:00:00:00:00:00')
  .replace(/Bosley Home/g, 'Home Wi-Fi')
  .replace(/tflixgu/g, 'plexuser')
  .replace(/sharon[ _]bosley/gi, (m) => (m.includes('_') ? 'plexuser' : 'Plex User'))
  .replace(/(?:curtis|l)?bosley/gi, 'plexuser')
  .replace(/TFlix-NAS/g, 'NAS')
  .replace(/tflix_nas/g, 'nas');

const snap = JSON.parse(scrub(fs.readFileSync(src, 'utf8')));
const out = { groups: snap.groups, entities: snap.entities, config: snap.config };
const dest = path.join(__dirname, '..', 'lib', 'fixtures', 'state.json');
fs.writeFileSync(dest, `${JSON.stringify(out)}\n`);
console.log(`wrote ${dest}: ${Object.keys(out.entities).length} entities, ${out.groups.length} groups`);
