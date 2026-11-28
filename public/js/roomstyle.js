// Per-room icon and accent for the Rooms picker. Known Home Assistant areas keep a
// fixed look; a new area uses its area.icon when we have a matching shape, else a
// door and muted steel.
const slug = (s) => String(s || '').toLowerCase().replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

export const FALLBACK = { icon: 'door', accent: '#7A8494' };

const STYLES = {
  basement: { icon: 'stairs', accent: '#6B8CAE' },
  deck: { icon: 'deck', accent: '#5B9A4A' },
  patio: { icon: 'deck', accent: '#5B9A4A' },
  porch: { icon: 'deck', accent: '#6B8A4A' },
  dining_room: { icon: 'dining', accent: '#C45C5C' },
  family_room: { icon: 'sofa', accent: '#E8A044' },
  foyer: { icon: 'door', accent: '#A89070' },
  kitchen: { icon: 'oven', accent: '#E07A3D' },
  living_room: { icon: 'tv', accent: '#4A8FBF' },
  nursery: { icon: 'crib', accent: '#8B7CC0' },
  office: { icon: 'desk', accent: '#3D6B8A' },
  mikeys_room: { icon: 'bed', accent: '#4A7A8A' },
  spare_bedroom: { icon: 'bed', accent: '#6A7B8C' },
  master_bedroom: { icon: 'bed', accent: '#5A6E8A' },
  bedroom: { icon: 'bed', accent: '#5A6E8A' },
  emmas_room: { icon: 'crib', accent: '#8B7CC0' },
  garage: { icon: 'garage', accent: '#6A7080' },
  attic: { icon: 'stairs', accent: '#7A6A5A' },
  laundry: { icon: 'laundry', accent: '#5A7A8A' },
  laundry_room: { icon: 'laundry', accent: '#5A7A8A' },
  bathroom: { icon: 'bath', accent: '#5A8A9A' },
  hallway: { icon: 'door', accent: '#8A8490' },
  christmas_lights: { icon: 'tree', accent: '#C8463C' },
};

const ALIAS = {
  living: 'living_room',
  livingroom: 'living_room',
  dining: 'dining_room',
  diningroom: 'dining_room',
  family: 'family_room',
  familyroom: 'family_room',
  mikey: 'mikeys_room',
  mikeys: 'mikeys_room',
  emma: 'emmas_room',
  emmas: 'emmas_room',
  entry: 'foyer',
  entryway: 'foyer',
  study: 'office',
  yard: 'deck',
  balcony: 'deck',
  spare: 'spare_bedroom',
  guest: 'spare_bedroom',
  guest_room: 'spare_bedroom',
  master: 'master_bedroom',
  bath: 'bathroom',
  powder_room: 'bathroom',
  basement_closet: 'basement',
};

const MDI = {
  sofa: 'sofa',
  couch: 'sofa',
  television: 'tv',
  'television-classic': 'tv',
  'television-box': 'tv',
  silverware: 'dining',
  'silverware-fork-knife': 'dining',
  'silverware-variant': 'dining',
  stove: 'oven',
  oven: 'oven',
  'toaster-oven': 'oven',
  'chef-hat': 'oven',
  fridge: 'oven',
  refrigerator: 'oven',
  bed: 'bed',
  'bed-empty': 'bed',
  'bed-king': 'bed',
  'bed-double': 'bed',
  'bed-queen': 'bed',
  cradle: 'crib',
  'baby-carriage': 'crib',
  'baby-face': 'crib',
  'baby-face-outline': 'crib',
  desk: 'desk',
  laptop: 'desk',
  'desktop-classic': 'desk',
  'desktop-tower': 'desk',
  monitor: 'desk',
  door: 'door',
  'door-closed': 'door',
  'door-open': 'door',
  'door-front': 'door',
  stairs: 'stairs',
  stair: 'stairs',
  flower: 'deck',
  tree: 'deck',
  'pine-tree': 'deck',
  'umbrella-beach': 'deck',
  'outdoor-lamp': 'deck',
  patio: 'deck',
  deck: 'deck',
  garage: 'garage',
  car: 'garage',
  'car-side': 'garage',
  'washing-machine': 'laundry',
  'tumble-dryer': 'laundry',
  shower: 'bath',
  bathtub: 'bath',
  toilet: 'bath',
};

export const ICONS = {
  tree: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path d="M24 3.5l3.3 5.3-3.3-1.6-3.3 1.6L24 3.5ZM24 9l10.5 12.4h-4.2l7.4 9.8h-5l7.8 10.3H7.5l7.8-10.3h-5l7.4-9.8h-4.2L24 9Zm-3 33.5h6V47h-6v-4.5Z"/></svg>`,
  stairs: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path d="M4 44V30h8V22h8V14h8V6h16v8H36v8H28v8H20v8H12v8H4Z"/></svg>`,
  deck: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><circle cx="35" cy="11" r="6.5"/><path d="M4 23h40v3.2H4V23Zm0 6.5h40V32H4v-2.5ZM8 26.5V44h3.2V26.5H8Zm9.6 0V44h3.2V26.5h-3.2Zm9.6 0V44h3.2V26.5h-3.2Zm9.6 0V44H40V26.5h-3.2Z"/></svg>`,
  dining: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path d="M14 6c0 6 2.4 9.4 5.2 10.6V42h3.2V16.6C25.2 15.4 27.6 12 27.6 6H24c0 3.8-1 6.4-2.2 7.4V6h-3.2v7.4C17.4 12.4 16.4 9.8 16.4 6H14Zm20.5 0v24.5c0 2.4-1.4 4.3-4.2 5V42h3.2v-5.2c4.2-1 6.4-4.2 6.4-8.3V6h-5.4Z"/></svg>`,
  sofa: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path d="M8 23c0-3.4 2.7-6.2 6.2-6.2H18V14c0-2.2 1.8-4 4-4h4c2.2 0 4 1.8 4 4v2.8h3.8c3.5 0 6.2 2.8 6.2 6.2v2.6H42v12h-5.2v3.2h-4V38H15.2v3.2h-4V38H6V25.6h2V23Zm4.2 0v2.6h23.6V23c0-1.2-1-2.2-2.2-2.2H14.4c-1.2 0-2.2 1-2.2 2.2Z"/></svg>`,
  door: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path d="M11 5h26v38H11V5Zm4.2 4.2v29.6h17.6V9.2H15.2Zm12.2 13.2a2.7 2.7 0 1 1 0 5.4 2.7 2.7 0 0 1 0-5.4Z"/></svg>`,
  oven: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path fill-rule="evenodd" d="M7 7h34v34H7V7Zm4.5 4.5h25v16h-25v-16ZM16 32.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm8 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm8 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"/></svg>`,
  tv: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path d="M6 8h36v24H6V8Zm4.2 4.2v15.6h27.6V12.2H10.2ZM8 36h32v3.2H8V36Zm11 3.2h10V42H19v-2.8Z"/></svg>`,
  crib: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path d="M8 18h4V8h4v10h16V8h4v10h4v22h-4v-4H12v4H8V18Zm4 14h24V22H12v10Zm5-8v8h3v-8h-3Zm7 0v8h3v-8h-3Zm7 0v8h3v-8h-3ZM8 42h32v3H8v-3Z"/></svg>`,
  desk: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path d="M13 6h22v15H13V6Zm3 3v9h16V9H16Zm6.5 15h5v3h-5v-3ZM6 31h36v3.2H33V44h-4.2v-9.8H19.2V44H15V34.2H6V31Z"/></svg>`,
  bed: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path d="M6 24c0-3.4 2.6-6.2 6-6.2h5.2V14c0-2.2 1.8-4 4-4h11.6c2.2 0 4 1.8 4 4v3.8H36c3.4 0 6 2.8 6 6.2v4h2v12h-5.2v3.2h-4V40H13.2v3.2h-4V40H4V28h2v-4Zm6 0v4h24v-4c0-1.2-1-2.2-2.2-2.2H14.2C13 21.8 12 22.8 12 24Z"/></svg>`,
  garage: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path d="M5 22.5 24 7l19 15.5V42H5V22.5Zm6.2 4.8h25.6V38H11.2V27.3Z"/></svg>`,
  laundry: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path fill-rule="evenodd" d="M8 6h32v36H8V6Zm5 5h22v5.2H13V11Zm11 7.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19Zm0 4a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11Z"/></svg>`,
  bath: `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true"><path d="M10 22c0-5.5 4-10 9.2-10 3.2 0 6 1.8 7.6 4.4V22H10Zm-2 3h32v6c0 6.2-4.6 10.5-10.2 11v3.6h-3.4V42H21.6v3.6h-3.4V42C12.6 41.5 8 37.2 8 31v-6Z"/></svg>`,
};

export const BULB = `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8a6.6 6.6 0 0 0-3.8 12l.8.6V17.5c0 .8.7 1.5 1.5 1.5h3c.8 0 1.5-.7 1.5-1.5V15.4l.8-.6A6.6 6.6 0 0 0 12 2.8Zm-2 16.2h4V20h-4v-1Z"/></svg>`;

const mdiKey = (raw) => {
  if (!raw || typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().replace(/^mdi[:-]/, '').replace(/_/g, '-');
};

const known = (s) => {
  const k = slug(s);
  if (!k) return null;
  if (STYLES[k]) return STYLES[k];
  const a = ALIAS[k];
  return (a && STYLES[a]) || null;
};

// Lookup order: room key, name, then HA area name, then a mapped area.icon, then the generic door.
export function roomStyle(room = {}) {
  const hit = known(room.key) || known(room.name) || known(room.area);
  if (hit) return { icon: hit.icon, accent: hit.accent };
  const mapped = MDI[mdiKey(room.areaIcon || room.icon)];
  if (mapped && ICONS[mapped]) return { icon: mapped, accent: FALLBACK.accent };
  return { icon: FALLBACK.icon, accent: FALLBACK.accent };
}

export function iconSvg(name) {
  return ICONS[name] || ICONS[FALLBACK.icon];
}

const hexRgb = (hex) => {
  const h = String(hex || '').replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  if (!Number.isFinite(n)) return [122, 132, 148];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export function accentVars(accent) {
  const [r, g, b] = hexRgb(accent || FALLBACK.accent);
  return `--accent:${accent};--accent-soft:rgba(${r},${g},${b},0.18);--accent-ring:rgba(${r},${g},${b},0.72);--accent-glow:rgba(${r},${g},${b},0.55);--accent-halo:rgba(${r},${g},${b},0.35)`;
}

// Shown plate lights that are on. Fans, switches and unavailable entities do not count.
export function lightsOn(room, entities = {}) {
  let n = 0;
  for (const s of (room && room.switches) || []) {
    const id = s.entity || s.id;
    if (!id || !String(id).startsWith('light.')) continue;
    const v = entities[id];
    if (v && v.state === 'on') n += 1;
  }
  return n;
}

export function colsFor(n) {
  const c = Math.max(0, n | 0);
  if (c <= 1) return 1;
  if (c <= 4) return 2;
  if (c <= 9) return 3;
  return 4;
}

export function rowsFor(n) {
  const c = colsFor(n);
  return c ? Math.ceil(Math.max(0, n | 0) / c) : 0;
}
