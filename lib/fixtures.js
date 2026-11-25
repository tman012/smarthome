'use strict';
// Fixture Home Assistant data for HA_MOCK=1 and the test suite. Shapes match what HA returns over
// the websocket (get_states and the area/device/entity registry lists).

const NOW = '2026-11-20T18:30:00+00:00';

function st(id, state, attrs = {}) {
  const name = attrs.friendly_name || id.split('.')[1].replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return {
    entity_id: id, state: String(state),
    attributes: { friendly_name: name, ...attrs },
    last_changed: NOW, last_updated: NOW, context: { id: 'x', parent_id: null, user_id: null },
  };
}

const reg = (entity_id, extra = {}) => ({
  entity_id, area_id: null, device_id: null, disabled_by: null, hidden_by: null, entity_category: null,
  name: null, original_name: null, platform: 'fixture', ...extra,
});

const MEDIA_FEATURES = 1 | 4 | 8 | 16 | 32 | 128 | 256 | 2048 | 16384;

function makeFixtures() {
  const areas = [
    { area_id: 'living_room', name: 'Living Room' },
    { area_id: 'kitchen', name: 'Kitchen' },
    { area_id: 'primary_bedroom', name: 'Primary Bedroom' },
    { area_id: 'office', name: 'Office' },
    { area_id: 'entry', name: 'Entry' },
    { area_id: 'garage', name: 'Garage' },
    { area_id: 'backyard', name: 'Backyard' },
  ];
  const devices = [
    { id: 'dev_speaker_lr', name: 'Living Room Speaker', area_id: 'living_room' },
    { id: 'dev_lock_front', name: 'Front Door Lock', area_id: 'entry' },
    { id: 'dev_cam_front', name: 'Front Door Camera', area_id: 'entry' },
    { id: 'dev_tv_office', name: 'Office TV', area_id: 'office' },
    { id: 'dev_door_sensor', name: 'Door Sensor', area_id: 'entry' },
    { id: 'dev_orphan', name: 'Orphan Device', area_id: 'gone_area' },
  ];

  const entities = [
    reg('light.living_room_ceiling', { area_id: 'living_room' }),
    reg('light.living_room_lamp', { area_id: 'living_room' }),
    reg('light.living_room_accent', { area_id: 'living_room' }),
    reg('switch.living_room_tv_outlet', { area_id: 'living_room' }),
    reg('climate.living_room_thermostat', { area_id: 'living_room' }),
    reg('cover.living_room_blinds', { area_id: 'living_room' }),
    reg('media_player.living_room_speaker', { device_id: 'dev_speaker_lr' }),
    reg('fan.living_room_fan', { area_id: 'living_room' }),
    reg('sensor.living_room_temperature', { area_id: 'living_room' }),
    reg('sensor.living_room_humidity', { area_id: 'living_room' }),
    reg('binary_sensor.living_room_motion', { area_id: 'living_room' }),
    reg('sensor.living_room_ceiling_rssi', { area_id: 'living_room', entity_category: 'diagnostic' }),
    reg('switch.living_room_boost', { area_id: 'living_room', hidden_by: 'user' }),
    reg('light.old_bulb', { area_id: 'living_room', disabled_by: 'integration' }),
    reg('button.living_room_restart', { area_id: 'living_room', entity_category: 'config' }),

    reg('light.kitchen_pendants', { area_id: 'kitchen' }),
    reg('light.kitchen_under_cabinet', { area_id: 'kitchen' }),
    reg('switch.kitchen_coffee_maker', { area_id: 'kitchen' }),
    reg('sensor.kitchen_power', { area_id: 'kitchen' }),
    reg('binary_sensor.kitchen_window', { area_id: 'kitchen' }),
    reg('media_player.kitchen_display', { area_id: 'kitchen' }),

    reg('light.bedside_left', { area_id: 'primary_bedroom' }),
    reg('light.bedside_right', { area_id: 'primary_bedroom' }),
    reg('climate.primary_bedroom', { area_id: 'primary_bedroom' }),
    reg('cover.primary_bedroom_shades', { area_id: 'primary_bedroom' }),
    reg('fan.primary_bedroom_fan', { area_id: 'primary_bedroom' }),
    reg('sensor.primary_bedroom_temperature', { area_id: 'primary_bedroom' }),
    reg('sensor.primary_bedroom_co2', { area_id: 'primary_bedroom' }),

    reg('light.office_desk', { area_id: 'office' }),
    reg('switch.office_monitor', { area_id: 'office' }),
    reg('media_player.office_tv', { device_id: 'dev_tv_office' }),
    reg('script.office_focus', { area_id: 'office' }),
    reg('sensor.office_temperature', { area_id: 'office' }),

    reg('light.entry_pendant', { area_id: 'entry' }),
    reg('lock.front_door', { device_id: 'dev_lock_front' }),
    reg('camera.front_door', { device_id: 'dev_cam_front' }),
    reg('binary_sensor.front_door', { device_id: 'dev_door_sensor' }),
    reg('sensor.front_door_battery', { device_id: 'dev_door_sensor', entity_category: 'diagnostic' }),
    reg('sensor.orphan_reading', { device_id: 'dev_orphan' }),

    reg('cover.garage_door', { area_id: 'garage' }),
    reg('lock.garage_entry', { area_id: 'garage' }),
    reg('camera.garage', { area_id: 'garage' }),
    reg('sensor.garage_temperature', { area_id: 'garage' }),
    reg('light.garage_shelf', { area_id: 'garage' }),

    reg('light.patio_string', { area_id: 'backyard' }),
    reg('switch.sprinklers', { area_id: 'backyard' }),
    reg('camera.backyard', { area_id: 'backyard' }),
    reg('sensor.backyard_temperature', { area_id: 'backyard' }),
    reg('binary_sensor.back_gate', { area_id: 'backyard' }),
  ];

  const states = [
    st('light.living_room_ceiling', 'on', { friendly_name: 'Living Room Ceiling', supported_color_modes: ['color_temp', 'hs'], color_mode: 'color_temp', brightness: 204, color_temp_kelvin: 3200, min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6500, hs_color: [30, 40], supported_features: 40 }),
    st('light.living_room_lamp', 'on', { friendly_name: 'Living Room Lamp', supported_color_modes: ['brightness'], color_mode: 'brightness', brightness: 140 }),
    st('light.living_room_accent', 'off', { friendly_name: 'Living Room Accent Strip', supported_color_modes: ['hs', 'color_temp'], color_mode: null, min_color_temp_kelvin: 2200, max_color_temp_kelvin: 6500 }),
    st('switch.living_room_tv_outlet', 'on', { friendly_name: 'Living Room TV Outlet', device_class: 'outlet' }),
    st('climate.living_room_thermostat', 'cool', { friendly_name: 'Living Room Thermostat', hvac_modes: ['off', 'heat', 'cool', 'auto'], hvac_action: 'cooling', current_temperature: 74, temperature: 72, min_temp: 60, max_temp: 85, target_temp_step: 1, current_humidity: 44, supported_features: 1 }),
    st('cover.living_room_blinds', 'open', { friendly_name: 'Living Room Blinds', current_position: 65, device_class: 'blind', supported_features: 15 }),
    st('media_player.living_room_speaker', 'playing', { friendly_name: 'Living Room Speaker', media_title: 'Midnight City', media_artist: 'M83', media_album_name: "Hurry Up, We're Dreaming", volume_level: 0.35, is_volume_muted: false, source: 'Spotify', source_list: ['Spotify', 'AirPlay', 'Line In', 'TV'], entity_picture: '/api/media_player_proxy/media_player.living_room_speaker?token=fixturetoken&cache=1', supported_features: MEDIA_FEATURES, device_class: 'speaker' }),
    st('fan.living_room_fan', 'on', { friendly_name: 'Living Room Fan', percentage: 50, percentage_step: 25, oscillating: false, supported_features: 1 | 2 | 16 | 32 }),
    st('sensor.living_room_temperature', '71.4', { friendly_name: 'Living Room Temperature', unit_of_measurement: '°F', device_class: 'temperature', state_class: 'measurement' }),
    st('sensor.living_room_humidity', '44', { friendly_name: 'Living Room Humidity', unit_of_measurement: '%', device_class: 'humidity' }),
    st('binary_sensor.living_room_motion', 'off', { friendly_name: 'Living Room Motion', device_class: 'motion' }),
    st('sensor.living_room_ceiling_rssi', '-61', { friendly_name: 'Living Room Ceiling RSSI', unit_of_measurement: 'dBm', device_class: 'signal_strength' }),
    st('switch.living_room_boost', 'off', { friendly_name: 'Living Room Boost' }),
    st('light.old_bulb', 'unavailable', { friendly_name: 'Old Bulb', supported_color_modes: ['onoff'] }),
    st('button.living_room_restart', 'unknown', { friendly_name: 'Living Room Restart' }),

    st('light.kitchen_pendants', 'on', { friendly_name: 'Kitchen Pendants', supported_color_modes: ['brightness'], color_mode: 'brightness', brightness: 255 }),
    st('light.kitchen_under_cabinet', 'off', { friendly_name: 'Kitchen Under Cabinet', supported_color_modes: ['color_temp'], color_mode: null, min_color_temp_kelvin: 2700, max_color_temp_kelvin: 5000 }),
    st('switch.kitchen_coffee_maker', 'off', { friendly_name: 'Kitchen Coffee Maker', device_class: 'outlet' }),
    st('sensor.kitchen_power', '1240', { friendly_name: 'Kitchen Power', unit_of_measurement: 'W', device_class: 'power' }),
    st('binary_sensor.kitchen_window', 'on', { friendly_name: 'Kitchen Window', device_class: 'window' }),
    st('media_player.kitchen_display', 'idle', { friendly_name: 'Kitchen Display', volume_level: 0.5, source_list: ['YouTube', 'Netflix'], supported_features: 1 | 4 | 8 | 128 | 256 | 2048 | 16384, device_class: 'tv' }),

    st('light.bedside_left', 'on', { friendly_name: 'Primary Bedroom Bedside Left', supported_color_modes: ['hs', 'color_temp'], color_mode: 'hs', brightness: 90, hs_color: [265, 70], min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6500 }),
    st('light.bedside_right', 'off', { friendly_name: 'Primary Bedroom Bedside Right', supported_color_modes: ['hs', 'color_temp'], color_mode: null, min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6500 }),
    st('climate.primary_bedroom', 'heat_cool', { friendly_name: 'Primary Bedroom Climate', hvac_modes: ['off', 'heat', 'cool', 'heat_cool'], hvac_action: 'idle', current_temperature: 70, target_temp_low: 67, target_temp_high: 73, min_temp: 55, max_temp: 85, target_temp_step: 1, supported_features: 3 }),
    st('cover.primary_bedroom_shades', 'closed', { friendly_name: 'Primary Bedroom Shades', current_position: 0, device_class: 'shade', supported_features: 15 }),
    st('fan.primary_bedroom_fan', 'off', { friendly_name: 'Primary Bedroom Fan', percentage: 0, percentage_step: 33.3, oscillating: false, supported_features: 1 | 2 | 16 | 32 }),
    st('sensor.primary_bedroom_temperature', '69.8', { friendly_name: 'Primary Bedroom Temperature', unit_of_measurement: '°F', device_class: 'temperature' }),
    st('sensor.primary_bedroom_co2', '612', { friendly_name: 'Primary Bedroom CO2', unit_of_measurement: 'ppm', device_class: 'carbon_dioxide' }),

    st('light.office_desk', 'on', { friendly_name: 'Office Desk Lamp', supported_color_modes: ['color_temp'], color_mode: 'color_temp', brightness: 178, color_temp_kelvin: 4500, min_color_temp_kelvin: 2700, max_color_temp_kelvin: 6500 }),
    st('switch.office_monitor', 'on', { friendly_name: 'Office Monitor', device_class: 'outlet' }),
    st('media_player.office_tv', 'paused', { friendly_name: 'Office TV', media_title: 'Planet Earth III', media_artist: 'Episode 4', volume_level: 0.2, is_volume_muted: false, source: 'HDMI 1', source_list: ['HDMI 1', 'HDMI 2', 'Netflix'], supported_features: MEDIA_FEATURES, device_class: 'tv' }),
    st('script.office_focus', 'off', { friendly_name: 'Office Focus', last_triggered: NOW }),
    st('sensor.office_temperature', '72.1', { friendly_name: 'Office Temperature', unit_of_measurement: '°F', device_class: 'temperature' }),

    st('light.entry_pendant', 'off', { friendly_name: 'Entry Pendant', supported_color_modes: ['brightness'], color_mode: null }),
    st('lock.front_door', 'locked', { friendly_name: 'Front Door Lock' }),
    st('camera.front_door', 'idle', { friendly_name: 'Front Door Camera', supported_features: 2 }),
    st('binary_sensor.front_door', 'off', { friendly_name: 'Front Door', device_class: 'door' }),
    st('sensor.front_door_battery', '86', { friendly_name: 'Front Door Battery', unit_of_measurement: '%', device_class: 'battery' }),
    st('sensor.orphan_reading', '3', { friendly_name: 'Orphan Reading' }),

    st('cover.garage_door', 'closed', { friendly_name: 'Garage Door', device_class: 'garage', supported_features: 3 }),
    st('lock.garage_entry', 'unlocked', { friendly_name: 'Garage Entry' }),
    st('camera.garage', 'streaming', { friendly_name: 'Garage Camera', supported_features: 2 }),
    st('sensor.garage_temperature', '58.2', { friendly_name: 'Garage Temperature', unit_of_measurement: '°F', device_class: 'temperature' }),
    st('light.garage_shelf', 'unavailable', { friendly_name: 'Garage Shelf', supported_color_modes: ['onoff'] }),

    st('light.patio_string', 'on', { friendly_name: 'Backyard Patio String', supported_color_modes: ['brightness'], color_mode: 'brightness', brightness: 120 }),
    st('switch.sprinklers', 'off', { friendly_name: 'Backyard Sprinklers', device_class: 'switch' }),
    st('camera.backyard', 'idle', { friendly_name: 'Backyard Camera', supported_features: 2 }),
    st('sensor.backyard_temperature', '51.6', { friendly_name: 'Backyard Temperature', unit_of_measurement: '°F', device_class: 'temperature' }),
    st('binary_sensor.back_gate', 'off', { friendly_name: 'Back Gate', device_class: 'opening' }),

    st('scene.movie_night', '2026-11-19T02:10:00+00:00', { friendly_name: 'Movie Night' }),
    st('scene.good_morning', '2026-11-20T12:00:00+00:00', { friendly_name: 'Good Morning' }),
    st('scene.all_off', 'unknown', { friendly_name: 'All Off' }),
    st('script.goodnight', 'off', { friendly_name: 'Goodnight', last_triggered: NOW }),
    st('script.away_mode', 'off', { friendly_name: 'Away Mode' }),
    st('automation.porch_lights_at_sunset', 'on', { friendly_name: 'Porch Lights at Sunset' }),
    st('automation.away_mode_lockup', 'off', { friendly_name: 'Away Mode Lockup' }),
    st('input_boolean.guest_mode', 'off', { friendly_name: 'Guest Mode' }),
    st('input_boolean.vacation', 'on', { friendly_name: 'Vacation' }),
    st('input_select.house_mode', 'Home', { friendly_name: 'House Mode', options: ['Home', 'Away', 'Night'] }),
    st('input_number.humidity_target', '45', { friendly_name: 'Humidity Target', min: 30, max: 60, step: 1, mode: 'slider', unit_of_measurement: '%' }),
    st('select.pool_mode', 'Auto', { friendly_name: 'Pool Mode', options: ['Auto', 'Spa', 'Off'] }),
    st('number.sprinkler_minutes', '20', { friendly_name: 'Sprinkler Minutes', min: 5, max: 60, step: 5, mode: 'box', unit_of_measurement: 'min' }),
    st('button.restart_router', 'unknown', { friendly_name: 'Restart Router' }),
    st('sensor.outdoor_temperature', '49.5', { friendly_name: 'Outdoor Temperature', unit_of_measurement: '°F', device_class: 'temperature' }),
    st('sensor.electricity_usage', '18.4', { friendly_name: 'Electricity Usage Today', unit_of_measurement: 'kWh', device_class: 'energy' }),
    st('sensor.next_dawn', '2026-11-21T11:48:00+00:00', { friendly_name: 'Next Dawn', device_class: 'timestamp' }),
    st('binary_sensor.internet', 'on', { friendly_name: 'Internet', device_class: 'connectivity' }),
    st('person.taylor', 'home', { friendly_name: 'Taylor' }),
    st('device_tracker.taylor_phone', 'home', { friendly_name: 'Taylor Phone', source_type: 'gps' }),
    st('sun.sun', 'below_horizon', { friendly_name: 'Sun' }),
    st('weather.home', 'partlycloudy', { friendly_name: 'Home', temperature: 49.5, temperature_unit: '°F', humidity: 62 }),
    st('conversation.home_assistant', 'unknown', { friendly_name: 'Home Assistant' }),
    st('tts.google_en_com', 'unknown', { friendly_name: 'Google en com' }),
  ];

  return { areas, devices, entities, states, config: { unit_system: { temperature: '°F' }, location_name: 'Home' } };
}

module.exports = { makeFixtures, st };
