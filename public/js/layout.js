// Curated names and ids: the cameras, thermostats, Music rooms and the Leave Home scene. Cameras and thermostats are defaults that
// Settings can change (see homeCameras and applyClimateSettings).
// Each slot lists camera ids in order of preference; the first one that exists in Home Assistant is shown.
export const CAMERAS = [
  ['camera.emmas_room_camera'],
  ['camera.mikey_cam'],
  ['camera.front_door_fluent'],
  ['camera.driveway_fluent'],
];

// -> the id each slot resolves to, in slot order; a slot with no existing camera is left out
export function pickCameras(slots, entities) {
  const out = [];
  for (const prefs of slots) {
    const id = prefs.find((x) => entities[x] && entities[x].domain === 'camera');
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

// The Cameras popup: once Settings are seeded (v2.9.83), every camera Home Assistant has, in Settings order, minus the ones turned
// off there; a camera new to Home Assistant shows at the end. Before that, the CAMERAS slots above.
export function homeCameras(entities, settings) {
  const c = settings && settings.cameras;
  if (!c || c.seeded !== true) return pickCameras(CAMERAS, entities);
  const all = Object.keys(entities || {}).filter((id) => entities[id] && entities[id].domain === 'camera' && !entities[id].hidden).sort();
  const have = new Set(all);
  const order = (c.order || []).filter((id) => have.has(id));
  const known = new Set(order);
  const hide = new Set(c.hidden || []);
  return [...order, ...all.filter((id) => !known.has(id))].filter((id) => !hide.has(id));
}

// The two cameras the Security popup shows.
export const SECURITY_CAMERAS = [
  ['camera.front_door_clear', 'camera.front_door_fluent'],
  ['camera.driveway_clear', 'camera.driveway_fluent'],
];

export const cameraLabel = (name) => String(name == null ? '' : name).replace(/\s+(Clear|Fluent)$/i, '').trim();

// Leave Home on the wall panel. Home Assistant has no such scene yet, so the button is a placeholder until one with this id
// exists (or rooms.json names another); nothing is created in Home Assistant.
export const LEAVE_HOME_SCENE = 'scene.leave_home';

// The two thermostat pills. `id` is the configured entity; when it is missing the pill looks for a climate entity whose
// entity_id or friendly name contains one of `match`. A pill with no entity is hidden.
export const CLIMATE_PILLS = [
  { key: 'main', name: 'Main Floor', id: 'climate.main_floor', match: ['main floor', 'main_floor', 'first floor', 'downstairs'] },
  { key: 'second', name: 'Second Floor', id: 'climate.upstairs', match: ['second floor', 'second_floor', '2nd floor', '2nd_floor', 'upstairs'] },
];

// Settings can rename a thermostat pill and pin it to a climate entity; an empty value keeps the default above.
const CLIMATE_DEFAULTS = CLIMATE_PILLS.map((p) => ({ ...p }));
export function applyClimateSettings(settings) {
  const c = (settings && settings.climate) || {};
  CLIMATE_PILLS.forEach((p, i) => {
    const d = CLIMATE_DEFAULTS[i];
    const o = c[p.key] || {};
    p.id = typeof o.id === 'string' && /^climate\.[a-z0-9_]+$/.test(o.id) ? o.id : d.id;
    p.name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 40) : d.name;
  });
}

// Music. Rooms are the live Echos (hidden while unavailable); `receiver` is the Echo that feeds the Denon.
// `short` labels the volume rows. Must match ROOMS in lib/audio.js.
export const AUDIO_EVERYWHERE = 'everywhere';
export const AUDIO_ROOMS = [
  { id: 'living_room', label: 'Living Room', short: 'Living Room', entity: 'media_player.family_room_echo' },
  { id: 'kitchen', label: 'Kitchen', short: 'Kitchen', entity: 'media_player.kitchen_kitchen_echo_show_10' },
  { id: 'office', label: 'Office', short: 'Office', entity: 'media_player.office_show_2' },
  { id: 'basement', label: 'Basement', short: 'Basement', entity: 'media_player.study' },
  { id: 'family_room', label: 'Family Room · Denon', short: 'Family Room', entity: 'media_player.family_room_echo_dot', receiver: true },
];
export const AUDIO_DENON = 'media_player.denon_avr_s760h';
// The Alexa Everywhere group's media_player. Home Assistant has used both of these ids; the one present in state is
// used. Present and unavailable means Everywhere cannot be played to. Must match lib/audio.js.
export const AUDIO_EVERYWHERE_ENTITIES = ['media_player.everywhere', 'media_player.everywhere_2'];
export const AUDIO_EVERYWHERE_ENTITY = AUDIO_EVERYWHERE_ENTITIES[0];
export function audioEverywhereEntity(e) {
  return AUDIO_EVERYWHERE_ENTITIES.find((id) => e && e[id]) || AUDIO_EVERYWHERE_ENTITY;
}
export const AUDIO_SOURCE = 'CBL/SAT';
export const AUDIO_SPOTIFY = 'media_player.family_room_bosley_spotify';

// Media players that never count or list: Plex sessions (other people's clients included).
export const MEDIA_EXCLUDE = /^media_player\.plex_/;

export const WEATHER = 'weather.forecast_home';

// Domains that belong in a room view.
export const ROOM_DOMAINS = new Set(['light', 'switch', 'input_boolean', 'fan', 'climate', 'cover', 'lock', 'media_player']);
