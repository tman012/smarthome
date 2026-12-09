// Map a SmartHome room to a kiosk photo in /img/rooms, or a moody glass fallback.

const FILES = {
  'family-room': 'family-room.jpg',
  'living-room': 'living-room.jpg',
  'master-bedroom': 'master-bedroom.jpg',
  'kids-bedroom': 'kids-bedroom.jpg',
  'mikeys_room': 'kids-bedroom.jpg',
  nursery: 'nursery.jpg',
  office: 'office.jpg',
  basement: 'basement.jpg',
  kitchen: 'kitchen.jpg',
  foyer: 'foyer.jpg',
};

const RULES = [
  [/family\s*room/, 'family-room'],
  [/living\s*room/, 'living-room'],
  [/(master|primary)\s*bed/, 'master-bedroom'],
  [/mikey|spare\s*bed|kids?\s*(bed|room)|child('s)?\s*room/, 'kids-bedroom'],
  [/nursery|baby/, 'nursery'],
  [/\boffice\b/, 'office'],
  [/basement|rec\s*room|media\s*room/, 'basement'],
  [/kitchen/, 'kitchen'],
  [/foyer|entry|front\s*hall/, 'foyer'],
];

export function normRoom(s) {
  return String(s || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function roomPhotoKey(room) {
  const blob = normRoom([room && room.key, room && room.name, room && room.area].filter(Boolean).join(' '));
  if (!blob) return '';
  for (const [re, key] of RULES) if (re.test(blob)) return key;
  const compact = blob.replace(/\s+/g, '-');
  if (FILES[compact]) return compact;
  return '';
}

// v2.9.192: photos picked in Settings ({ [room key]: { v } } from /api/room-images). A room with one uses it, cache-busted by v;
// every other room keeps the built-in photo.
let custom = {};
export function setRoomImages(map) {
  const next = map && typeof map === 'object' ? map : {};
  const same = JSON.stringify(next) === JSON.stringify(custom);
  custom = next;
  return !same;
}
export const customPhotoUrl = (key) => (custom[key] && /^[a-z0-9_]{1,60}$/.test(key) ? `/api/room-images/${key}.jpg?v=${encodeURIComponent(custom[key].v)}` : '');
export const defaultPhotoUrl = (room) => {
  const key = roomPhotoKey(room);
  return key && FILES[key] ? `/img/rooms/${FILES[key]}` : '';
};

export function roomPhotoUrl(room) {
  return (room && customPhotoUrl(room.key)) || defaultPhotoUrl(room);
}

export function roomPhotoStyle(room) {
  const url = roomPhotoUrl(room);
  if (url) return `background-image:url('${url}')`;
  return '';
}
