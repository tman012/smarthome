# SmartHome: hardcoded Home Assistant config audit (v2.9.82 → v2.9.83)

Audited Nov 27, 2026 against commit f029576 (v2.9.82) and a read-only pull of Home Assistant's area, device and entity
registries and states. No secrets in this file. "Fixture" files (`lib/fixtures*`, `lib/state-fixture.js`, `lib/mock-*.js`,
`test/`) hold entity ids for the mock/test stack only and are not listed.

## What Home Assistant already drove before v2.9.83

- Registries (areas, devices, entities) are loaded over the WebSocket API at connect and re-read only when Home Assistant sends
  `area_registry_updated` / `device_registry_updated` / `entity_registry_updated` (debounced 400 ms). No polling. This is the
  cache: event-invalidated, no TTL needed.
- Room list: every HA area with a light or fan (`public/js/rooms.js` `roomChoices`). Room names are the HA area names; paddle
  labels are live `friendly_name`s.
- Settings → Rooms (v2.9.17): hide rooms, reorder rooms, per-room light/switch/fan on/off and order.

## Hardcoded items found

| # | Where | What | v2.9.83 status |
|---|---|---|---|
| 1 | `lib/rooms.json` | Kitchen plate: `light.kitchen_island_lights`, `light.kitchen_table_light`, `fan.kitchen_table` (+ fan speeds, `dimmer`), placeholder `scene.leave_home`. Table Light and the fan are in **no HA area**. | **Converted.** Seeded once into Settings as entities *added* to Kitchen; rooms.json is now only read for that seed and for optional label/dimmer/speeds metadata. |
| 2 | `public/js/rooms.js` | A plate showed at most 4 switches; with any saved per-room order, entities new to the HA area never appeared; areas without a rooms.json entry showed only lights and fans (switches never by default). | **Converted.** Seeded rooms: the area's lights, fans and switches + added entities, in Settings order; anything new to HA shows automatically (on); up to 8 switches. |
| 3 | `public/js/rooms.js` `plateGangs` | "Whole Room" paddle: fixed label, members fixed to the plate's lights. | **Converted.** Per room: rename, leave lights out, add other lights or switches of the room. |
| 4 | `public/js/layout.js` `CAMERAS` | Cameras popup / menu: `camera.emmas_room_camera`, `camera.mikey_cam`, `camera.front_door_fluent`, `camera.driveway_fluent`. | **Converted.** Settings → Cameras lists every HA camera; seeded with these four on, in this order; new cameras show automatically. |
| 5 | `public/js/layout.js` `CLIMATE_PILLS` | "Main Floor" → `climate.main_floor`, "Second Floor" → `climate.upstairs`, with name-match fallback. | **Converted.** Settings → Climate: rename each and pin it to any HA climate entity; blank = current behavior. |
| 6 | `public/js/layout.js` `SECURITY_CAMERAS` | Security popup: `camera.front_door_clear`/`_fluent`, `camera.driveway_clear`/`_fluent`. | Deferred: the Security popup is not reachable from the current menu. |
| 7 | `public/js/layout.js` `AUDIO_ROOMS`, `AUDIO_DENON`, `AUDIO_EVERYWHERE_ENTITIES`, `AUDIO_SPOTIFY`, `AUDIO_SOURCE`; `lib/audio.js` `ROOMS`, `DENON`, `EVERYWHERE_ENTITIES`, Alexa device names; `lib/spotify.js` Spotify entity | Music rooms (5 Echos), Denon receiver + CBL/SAT, Everywhere group, Spotify entity. Must match between client and server. | Deferred: tied to Alexa device names and the Spotify start/transfer path and its v2.9.82 call budget; a change there needs real playback to verify and test plays are not allowed. |
| 8 | `lib/lights.js` `KITCHEN_LIGHTS` + `LIGHTS_GROUP_ENTITY` env | Whole-house "Lights" pill group (env, auto-detected house group, else Kitchen virtual group). | Deferred: the Lights pill is not reachable from the current menu (`openLights` has no caller). The visible "whole" switch is Whole Room (#3). |
| 9 | `public/js/layout.js` `LEAVE_HOME_SCENE` | `scene.leave_home` placeholder. | Not used by any screen; left as is. |
| 10 | `public/js/layout.js` `WEATHER`, `lib/weather.js` | `weather.forecast_home` default. | Already configurable (Settings → Weather, shown when HA has more than one). |
| 11 | `public/js/layout.js` `MEDIA_EXCLUDE`, `ROOM_DOMAINS` | Plex players never counted; domains for the old side panel. | Rules, not entities; left as is. |
| 12 | `HOME_ROOM`, `HARMONY_*` env | Default room; optional Harmony path. | Env config; left as is. |

## Defaults chosen

- **Day of the update:** every room, its paddle order, Whole Room and the Cameras popup look exactly as in v2.9.82 (seeded from
  what v2.9.82 shows; entities that were not on a plate are saved as off).
- **New entity in an HA area (light, fan or switch):** shows on that room's plate, at the end, turned on. Hidden-by-HA entities,
  disabled entities and light/fan groups are never added.
- **New HA area with lights/fans/switches:** appears as a new room with everything on.
- **Whole Room members:** every light on the plate, unless left out in Settings; a new light joins Whole Room automatically.
  Switches are members only when picked; fans never.
- **New camera:** shows in the Cameras popup, at the end.
- Overrides live in `data/settings.json` (version 2: `rooms.names`, `rooms.seeded`, per-room `added` and `whole`, `cameras`,
  `climate`), backed up to `settings.json.bak` on every save. No tokens.
