'use strict';
// Rebuilds raw Home Assistant data (states + area/device/entity registries) from a saved
// /api/state snapshot, so HA_MOCK can serve a real home through the normal server pipeline.
const fs = require('fs');
const path = require('path');

const NOW = '2026-11-20T23:54:00+00:00';
const FIXTURE = path.join(__dirname, 'fixtures', 'state.json');

const bit = (cond, n) => (cond ? n : 0);

function featuresFor(domain, caps) {
  if (!caps) return undefined;
  switch (domain) {
    case 'climate': return bit(caps.target, 1) | bit(caps.range, 2);
    case 'cover': return bit(caps.open, 1) | bit(caps.close, 2) | bit(caps.position, 4) | bit(caps.stop, 8);
    case 'fan': return bit(caps.speed, 1) | bit(caps.oscillate, 2) | bit(caps.direction, 4) | bit(caps.preset, 8);
    case 'media_player':
      return bit(caps.pause, 1) | bit(caps.volume, 4) | bit(caps.mute, 8) | bit(caps.prev, 16) | bit(caps.next, 32)
        | bit(caps.power, 128 | 256) | bit(caps.source, 2048);
    default: return undefined;
  }
}

function rawAttrs(view) {
  const { caps, modes, minK, maxK, art, cam, features: camFeatures, brand, model, fst, ...rest } = view.attrs || {};
  const a = { friendly_name: view.name, ...rest };
  if (view.domain === 'camera') {
    // Same attribute set the live Google Nest cameras report, including the secrets the server must not forward.
    if (brand) a.brand = brand;
    if (model) a.model_name = model;
    if (fst) a.frontend_stream_type = fst;
    a.supported_features = camFeatures || 0;
    a.access_token = `fixtureaccess${view.id.length}0123456789abcdef`;
    a.entity_picture = `/api/camera_proxy/${view.id}?token=${a.access_token}`;
  }
  if (view.domain === 'light') {
    a.supported_color_modes = modes || [];
    a.min_color_temp_kelvin = minK;
    a.max_color_temp_kelvin = maxK;
  }
  const features = featuresFor(view.domain, caps);
  if (features !== undefined) a.supported_features = features;
  if (view.domain === 'media_player' && art) a.entity_picture_local = `/api/media_player_proxy/${view.id}`;
  return a;
}

function fromSnapshot(snap) {
  const areas = []; const entities = []; const states = [];
  const areaOf = new Map(); const hidden = new Set();
  for (const g of snap.groups) {
    if (g.kind === 'area') {
      areas.push({ area_id: g.key.slice(5), name: g.name });
      for (const id of [...g.ids, ...g.hiddenIds]) areaOf.set(id, g.key.slice(5));
    }
    for (const id of g.hiddenIds) hidden.add(id);
  }
  for (const [id, view] of Object.entries(snap.entities)) {
    states.push({
      entity_id: id, state: view.state, attributes: rawAttrs(view),
      last_changed: NOW, last_updated: NOW, context: { id: 'x', parent_id: null, user_id: null },
    });
    entities.push({
      entity_id: id, area_id: areaOf.get(id) || null, device_id: null, disabled_by: null,
      hidden_by: hidden.has(id) ? 'user' : null, entity_category: null, name: null, original_name: null, platform: 'fixture',
    });
  }
  return {
    areas, devices: [], entities, states,
    config: { unit_system: { temperature: (snap.config && snap.config.tempUnit) || '°F' }, location_name: 'Home' },
  };
}

function makeStateFixtures(file = FIXTURE) {
  return fromSnapshot(JSON.parse(fs.readFileSync(file, 'utf8')));
}

// The other cameras of the real home: Reolink-style pairs (no brand, no frontend_stream_type, idle) in a _clear and a
// _fluent variant for the front door and the driveway, plus telephoto and Living Room extras that Home never shows.
// `clear` picks which _clear entities exist: 'both' (default), 'front', 'driveway' or 'none'. Home shows the _fluent cameras;
// the Security popup still prefers _clear.
const HOME_CAMERAS = [
  ['camera.front_door_clear', 'Front Door Clear', ['hls']],
  ['camera.driveway_clear', 'Driveway Clear', ['hls']],
  ['camera.front_door_fluent', 'Front Door Fluent', ['hls', 'web_rtc']],
  ['camera.driveway_fluent', 'Driveway Fluent', ['hls', 'web_rtc']],
  ['camera.front_door_telephoto_fluent', 'Front Door Telephoto Fluent', ['hls', 'web_rtc']],
  ['camera.driveway_telephoto_fluent', 'Driveway Telephoto Fluent', ['hls', 'web_rtc']],
  ['camera.mikey_fluent', 'Living Room Fluent', ['hls', 'web_rtc']],
];

function homeCamera([id, name]) {
  const token = `fixtureaccess${id.length}0123456789abcdef`;
  return {
    entity_id: id, state: 'idle',
    attributes: { friendly_name: name, supported_features: 2, access_token: token, entity_picture: `/api/camera_proxy/${id}?token=${token}` },
    last_changed: NOW, last_updated: NOW, context: { id: 'x', parent_id: null, user_id: null },
  };
}

// Capability sets for the Kitchen Table Fan in the mock home. HA fan feature bits: 1 speed, 2 oscillate, 4 direction, 8 preset.
const STEP12 = 100 / 12;
const FANS = {
  live: { features: 57, attributes: { percentage: 0, percentage_step: STEP12, preset_mode: 'normal', preset_modes: ['normal', 'natural', 'sleep', 'reverse'] } },
  full: { features: 1 | 2 | 4 | 8 | 16 | 32, attributes: { percentage: 0, percentage_step: 25, oscillating: false, direction: 'forward', preset_mode: null, preset_modes: ['auto', 'sleep', 'breeze'] } },
  speed: { features: 1 | 16 | 32, attributes: { percentage: 0, percentage_step: 100 / 12 } },
  minimal: { features: 16 | 32, attributes: {} },
};

function withKitchenFan(fx, kind = 'live') {
  const fan = FANS[kind];
  if (!fan) throw new Error(`unknown fan option: ${kind}`);
  return {
    ...fx,
    states: fx.states.map((s) => (s.entity_id !== 'fan.kitchen_table' ? s : {
      ...s, attributes: { friendly_name: s.attributes.friendly_name, supported_features: fan.features, ...fan.attributes },
    })),
  };
}

// The live home's climate, fan and light-group shapes, as Ops reported them: both thermostats advertise 411, the
// Kitchen Table Fan has speed and presets (57), the Emma's Fan fan has auto among its presets, the family room fan is
// unavailable (49), and a light group lists its members in entity_id.
// The live Echos (official alexa_devices integration): five reachable ones, idle, advertising 5644 until they play.
const ECHOS = {
  'media_player.family_room_echo': 'Living Room Echo',
  'media_player.family_room_echo_dot': 'Family room Echo Dot',
  'media_player.kitchen_kitchen_echo_show_10': 'Kitchen Echo Show 10',
  'media_player.office_show_2': 'Office Echo Show 8',
  'media_player.study': 'Basement Echo Dot',
};

// The six light groups the live home has (member counts 5, 6, 3, 3, 1, 1). Each is one room's; none covers the house.
const ROOM_GROUPS = {
  'light.family_room': ['light.family_room_lamp', 'light.family_room_mantel', 'light.family_room_tv_christmas_lights', 'light.hue_color_lamp_1', 'light.hue_white_lamp_1'],
  'light.lawn': ['light.hue_lily_outdoor_spotlight_1', 'light.hue_lily_outdoor_spotlight_2', 'light.hue_lily_outdoor_spotlight_3', 'light.hue_lily_outdoor_spotlight_4', 'light.hue_lily_outdoor_spotlight_5', 'light.hue_lily_xl_outdoor_spot_2'],
  'light.basement': ['light.basement_lamp', 'light.basement_lamp_2', 'light.basement_floor_lamp_big'],
  'light.mikeys_room': ['light.mikey_s_room_main', 'light.mikey_s_room', 'light.mikey_s_room_segment_1'],
  'light.office_3': ['light.office_2'],
  'light.dining_room': ['light.dining_1'],
};

function withLiveShape(fx) {
  const patch = {
    'climate.main_floor': { supported_features: 411, preset_modes: ['none', 'eco'], preset_mode: 'none', fan_modes: ['on', 'off'], fan_mode: 'off' },
    'climate.upstairs': { supported_features: 411, preset_modes: ['none', 'eco'], preset_mode: 'none', fan_modes: ['on', 'off'], fan_mode: 'off' },
    'fan.ceiling_fan': { supported_features: 57, percentage_step: STEP12, preset_mode: 'normal', preset_modes: ['auto', 'normal', 'natural', 'sleep'] },
    'fan.family_room_ceiling_fan': { supported_features: 49, percentage_step: STEP12 },
  };
  for (const [id, name] of Object.entries(ECHOS)) patch[id] = { friendly_name: name, supported_features: 5644, device_class: 'speaker' };
  patch['media_player.denon_avr_s760h'] = {
    supported_features: 69004, media_title: undefined,
    source_list: ['AUX1', 'AUX2', 'Blu-ray', 'Bluetooth', 'CBL/SAT', 'Game', 'HEOS Music', 'Media Player', 'Phono', 'Source', 'TV Audio', 'Tuner'],
    sound_mode: 'DOLBY DIGITAL', sound_mode_list: ['MUSIC', 'MOVIE', 'GAME', 'AUTO', 'STANDARD', 'VIRTUAL', 'MATRIX', 'ROCK ARENA', 'JAZZ CLUB', 'MONO MOVIE', 'DIRECT', 'PURE DIRECT', 'DOLBY DIGITAL', 'DTS SURROUND', 'MCH STEREO', 'STEREO'],
  };
  patch['remote.harmony_hub'] = { activity_list: ['Watch Chromecast', 'Watch Ugoos', 'SHIELD TV'], current_activity: 'PowerOff' };
  for (const [id, members] of Object.entries(ROOM_GROUPS)) patch[id] = { ...(patch[id] || {}), entity_id: members };
  const states = fx.states.map((s) => (patch[s.entity_id] ? { ...s, attributes: { ...s.attributes, ...patch[s.entity_id] } } : s));
  const entities = (fx.entities || []).map((e) => (ECHOS[e.entity_id] ? { ...e, device_id: `device_${e.entity_id.split('.')[1]}`, platform: 'alexa_devices' } : e));
  states.push({
    entity_id: 'light.kitchen_lights', state: 'on', last_changed: NOW, last_updated: NOW, context: {},
    attributes: { friendly_name: 'Kitchen Lights', entity_id: ['light.kitchen_island_lights', 'light.kitchen_table_light'], supported_color_modes: ['color_temp'], color_mode: 'color_temp', color_temp_kelvin: 3270, min_color_temp_kelvin: 2700, max_color_temp_kelvin: 6500, brightness: 255 },
  });
  return withSpotify(withKitchenFan({ ...fx, states, entities }, 'live'), 'shell');
}

// The official Spotify integration: one media_player, named for the account. In the shell state Spotify has no Connect
// session: idle, SELECT_SOURCE only, no source list, no media, no volume. An active session adds the recently active Connect
// devices, browse and play_media, transport, volume and the current track (HA bits: 4 volume, 1 pause, 16 prev, 32 next,
// 512 play_media, 2048 select_source, 16384 play, 131072 browse).
const SPOTIFY = 'media_player.family_room_bosley_spotify';
const SPOTIFY_ACTIVE_BITS = 4 | 1 | 2 | 16 | 32 | 512 | 2048 | 16384 | 32768 | 131072 | 262144;
const SPOTIFY_DEVICES = ['Living Room Echo', 'Family room Echo Dot', 'Everywhere', 'Denon AVR-S760H'];

function withSpotify(fx, mode = 'shell', { features: baseFeatures = SPOTIFY_ACTIVE_BITS, devices = SPOTIFY_DEVICES, search = false } = {}) {
  const features = search ? baseFeatures | 1048576 : baseFeatures;
  if (!['shell', 'playing', 'paused', 'idle'].includes(mode)) throw new Error(`unknown spotify option: ${mode}`);
  const attributes = { friendly_name: 'Bosley Spotify', supported_features: 2048 };
  let state = 'idle';
  if (mode !== 'shell') {
    Object.assign(attributes, { supported_features: features, source_list: devices, ...(features & 4 ? { volume_level: 0.4 } : {}) });
    if (mode !== 'idle') {
      state = mode;
      Object.assign(attributes, {
        source: devices[0], media_title: 'Midnight City', media_artist: 'M83', media_album_name: "Hurry Up, We're Dreaming",
        entity_picture: `/api/media_player_proxy/${SPOTIFY}?token=fixturetoken&cache=0`,
        media_duration: 183, media_position: 62, media_position_updated_at: new Date().toISOString(),
        ...(features & 32768 ? { shuffle: false } : {}), ...(features & 262144 ? { repeat: 'off' } : {}),
      });
    }
  }
  const entry = { entity_id: SPOTIFY, state, last_changed: NOW, last_updated: NOW, context: {}, attributes };
  const entities = (fx.entities || []).filter((e) => e.entity_id !== SPOTIFY);
  entities.push({ entity_id: SPOTIFY, area_id: null, device_id: 'device_bosley_spotify', disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: 'Bosley Spotify', platform: 'spotify' });
  return { ...fx, states: [...fx.states.filter((s) => s.entity_id !== SPOTIFY), entry], entities };
}

// The home without a Kitchen light group, so the Kitchen pill falls back to its virtual group of the table and island lights.
function withoutKitchenGroup(fx) {
  return { ...fx, states: fx.states.filter((s) => s.entity_id !== 'light.kitchen_lights'), entities: (fx.entities || []).filter((e) => e.entity_id !== 'light.kitchen_lights') };
}

function withOnOffLight(fx, id = 'light.kitchen_island_lights') {
  return {
    ...fx,
    states: fx.states.map((s) => (s.entity_id !== id ? s : {
      ...s, attributes: { friendly_name: s.attributes.friendly_name, supported_color_modes: ['onoff'], color_mode: s.state === 'on' ? 'onoff' : null, supported_features: 0 },
    })),
  };
}

// A light that does color temperature and full color, so its popup shows both preset rows.
function withColorLight(fx, id = 'light.kitchen_island_lights') {
  return {
    ...fx,
    states: fx.states.map((s) => (s.entity_id !== id ? s : {
      ...s, attributes: { ...s.attributes, supported_color_modes: ['color_temp', 'xy'], color_mode: 'color_temp', color_temp_kelvin: 3000, min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6500 },
    })),
  };
}

function withHomeCameras(fx, { clear = 'both' } = {}) {
  const keep = { both: ['front_door', 'driveway'], front: ['front_door'], driveway: ['driveway'], none: [] }[clear];
  if (!keep) throw new Error(`unknown clear option: ${clear}`);
  const list = HOME_CAMERAS.filter(([id]) => !id.endsWith('_clear') || keep.includes(id.replace(/^camera\./, '').replace(/_clear$/, '')));
  const cameraTypes = Object.fromEntries(list.map(([id, , types]) => [id, { types, still: 'real' }]));
  return {
    fx: {
      ...fx,
      states: [...fx.states, ...list.map(homeCamera)],
      entities: [...fx.entities, ...list.map(([id]) => ({
        entity_id: id, area_id: null, device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: null, platform: 'fixture',
      }))],
    },
    cameraTypes,
  };
}

// A whole-house light group (a light.* listing several lights and named for the whole house), for the Lights pill to find.
function withHouseGroup(fx, { id = 'light.whole_house', name = 'Whole House', members } = {}) {
  const lights = fx.states.filter((s) => s.entity_id.startsWith('light.') && !Array.isArray(s.attributes.entity_id)).map((s) => s.entity_id);
  const list = members || lights.slice(0, 12);
  const entry = {
    entity_id: id, state: 'on', last_changed: NOW, last_updated: NOW, context: {},
    attributes: { friendly_name: name, entity_id: list, supported_color_modes: ['color_temp', 'xy'], color_mode: 'color_temp', color_temp_kelvin: 3105, min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6535, brightness: 200 },
  };
  return { ...fx, states: [...fx.states.filter((s) => s.entity_id !== id), entry], entities: [...(fx.entities || []).filter((e) => e.entity_id !== id), { entity_id: id, area_id: null, device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: name, platform: 'group' }] };
}

// Locks and an alarm panel, which the live home does not have. kind: 'locks' | 'alarm' | 'alarm_code' | 'both' (alarm with a code).
function withSecurity(fx, kind = 'both') {
  const add = [];
  const ent = (id, name) => ({ entity_id: id, area_id: null, device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: name, platform: 'mock' });
  const entries = [];
  const st = (id, state, attributes) => { add.push({ entity_id: id, state, last_changed: NOW, last_updated: NOW, context: {}, attributes }); entries.push(ent(id, attributes.friendly_name)); };
  if (kind === 'locks' || kind === 'both') {
    st('lock.front_door', 'locked', { friendly_name: 'Front Door', supported_features: 0 });
    st('lock.back_door', 'unlocked', { friendly_name: 'Back Door', supported_features: 0 });
  }
  if (kind === 'alarm') st('alarm_control_panel.home_alarm', 'disarmed', { friendly_name: 'Home Alarm', supported_features: 1 | 2 | 4 });
  if (kind === 'alarm_code' || kind === 'both') st('alarm_control_panel.home_alarm', 'disarmed', { friendly_name: 'Home Alarm', supported_features: 1 | 2 | 4, code_format: 'number', code_arm_required: true });
  return { ...fx, states: [...fx.states, ...add], entities: [...(fx.entities || []), ...entries] };
}

// The three scenes Home's shelf looks for. The live home has none, so the shelf shows placeholders there.
function withScenes(fx, names = ['Arrive Home', 'Wake Up', 'Leave Home']) {
  const add = names.map((n) => ({ entity_id: `scene.${n.toLowerCase().replace(/\s+/g, '_')}`, state: 'unknown', last_changed: NOW, last_updated: NOW, context: {}, attributes: { friendly_name: n } }));
  const ids = new Set(add.map((a) => a.entity_id));
  const entries = add.map((a) => ({ entity_id: a.entity_id, area_id: null, device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: a.attributes.friendly_name, platform: 'mock' }));
  return { ...fx, states: [...fx.states.filter((s) => !ids.has(s.entity_id)), ...add], entities: [...(fx.entities || []).filter((e) => !ids.has(e.entity_id)), ...entries] };
}

// v2.9.171: the live home's two Roborocks as Home Assistant reports them: the S8 in the Family Room and the S6 Pure in the Kitchen, each a
// vacuum.* entity with its battery as a hidden sensor (newer Home Assistant no longer sends battery_level), plus the S8 dock's switch, which
// is in the area too and must never be mistaken for the vacuum. Features: PAUSE 4, STOP 8, RETURN_HOME 16, FAN_SPEED 32, BATTERY 64,
// SEND_COMMAND 256, LOCATE 512, CLEAN_SPOT 1024, STATE 4096, START 8192.
const VACUUM_FEATURES = 4 | 8 | 16 | 32 | 512 | 1024 | 4096 | 8192 | 256;
function withVacuums(fx, { s8 = 'docked', s6 = 'docked', s8Battery = '100', s6Battery = '83' } = {}) {
  const st = (entity_id, state, attributes) => ({ entity_id, state, attributes, last_changed: NOW, last_updated: NOW, context: { id: 'x', parent_id: null, user_id: null } });
  const reg = (entity_id, area_id, hidden) => ({ entity_id, area_id, device_id: null, disabled_by: null, hidden_by: hidden ? 'integration' : null, entity_category: hidden ? 'diagnostic' : null, name: null, original_name: null, platform: 'roborock' });
  const add = [
    [st('vacuum.family_room_roborock_s8', s8, { friendly_name: 'Roborock S8', supported_features: VACUUM_FEATURES, fan_speed: 'balanced', fan_speed_list: ['quiet', 'balanced', 'turbo', 'max'] }), reg('vacuum.family_room_roborock_s8', 'family_room', false)],
    [st('sensor.family_room_roborock_s8_battery', s8Battery, { friendly_name: 'Roborock S8 Battery', unit_of_measurement: '%', device_class: 'battery' }), reg('sensor.family_room_roborock_s8_battery', 'family_room', true)],
    [st('switch.family_room_roborock_s8_dock_dust_emptying', 'off', { friendly_name: 'Roborock S8 Dock Dust emptying' }), reg('switch.family_room_roborock_s8_dock_dust_emptying', 'family_room', false)],
    [st('vacuum.roborock_s6_pure', s6, { friendly_name: 'Roborock S6 Pure', supported_features: VACUUM_FEATURES }), reg('vacuum.roborock_s6_pure', 'kitchen', false)],
    [st('sensor.roborock_s6_pure_battery', s6Battery, { friendly_name: 'Roborock S6 Pure Battery', unit_of_measurement: '%', device_class: 'battery' }), reg('sensor.roborock_s6_pure_battery', 'kitchen', true)],
  ];
  const ids = new Set(add.map(([x]) => x.entity_id));
  return {
    ...fx,
    states: [...fx.states.filter((x) => !ids.has(x.entity_id)), ...add.map(([x]) => x)],
    entities: [...(fx.entities || []).filter((x) => !ids.has(x.entity_id)), ...add.map(([, r]) => r)],
  };
}

module.exports = { withVacuums, VACUUM_FEATURES, SPOTIFY_ACTIVE_BITS, withHouseGroup, withSecurity, withScenes, ROOM_GROUPS, makeStateFixtures, fromSnapshot, withHomeCameras, withKitchenFan, withLiveShape, withoutKitchenGroup, withSpotify, SPOTIFY_DEVICES, withOnOffLight, withColorLight, FANS, HOME_CAMERAS, FIXTURE };
