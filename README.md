# SmartHome

Self-hosted dashboard PWA for Home Assistant, styled after Apple Home on iPad (tablet-first, 1280x800 landscape). Node 22 on Alpine, no runtime dependencies, runs next to Game Day (`sports-hub`, 5090) and Live TV (`tv-guide`, 5095) on the docker-server.

## Deploy (Ops)

```bash
cd /home/tbosley02
git clone <repo-url> smarthome        # first time; afterwards `git pull`
cd smarthome
cp .env.example .env && chmod 600 .env && $EDITOR .env
docker compose up -d --build
curl -s localhost:5091/api/health
```

Path on the server: `/home/tbosley02/smarthome`. Container `smarthome`, image `smarthome:latest`, host port `5091` to container `8080`, `TZ=America/New_York`.

### `.env`

| Key | Value |
| --- | --- |
| `HA_URL` | Home Assistant base URL, default `http://192.168.1.162:8123` |
| `HA_TOKEN` | Long-lived access token (HA profile page). Stays on the server: never sent to browsers, never logged. |
| `REMOTE_PIN` | 4 digits, required for tunnel access. If missing or invalid, remote access is disabled (fail closed). LAN is unaffected. |
| `REMOTE_SECRET` | 16+ random characters that sign session cookies. Changing it or the PIN signs every device out. |

`.env` is gitignored. Only `.env.example` (placeholders) is committed.

### Cloudflare tunnel

Add a public hostname route: `smarthome.tflixapp.com` -> `http://localhost:5091`.

Requests that arrive through the tunnel (Host `smarthome.tflixapp.com`, or `CF-Connecting-IP` / `CF-Ray` headers) need the owner PIN. LAN requests do not. If lockouts need clearing from the LAN: `curl -X POST localhost:5091/api/pin/unlock`.

### Operations

- Health: `GET /api/health` returns 200 even when Home Assistant is unreachable; the server keeps retrying with backoff (1 s up to 30 s). `ha.connected` shows the link state.
- Logs: `docker logs smarthome` (json-file, 5 MB x 3).
- Update: `git pull && docker compose up -d --build`.

## Music (v2.9.219): rebuilt, Spotify Connect by uri

Music is one page (`public/js/music.js`, `public/css/music.css`) with a view stack inside a single sheet: Home (a greeting, six quick tiles from Recently Played and playlists, rails for Your Playlists with Liked Songs first, Recently Played, Albums, Artists, each with See all), an album / playlist / artist page (art-tinted header, Play, Shuffle, tracks), Search (top result, songs, rails), a mini player pinned to the foot, a full Now Playing view (art-tinted backdrop, scrubber, shuffle, previous, play/pause, next, repeat, speaker and volume) and a speaker panel (every room with its Home photo, status and volume; Everywhere). Opening Music paints at once from memory or localStorage and refreshes behind the screen; details are read ahead on touch; going back never rebuilds a view. Presses use the app's instant press mark. The page replaces `audio.js`, `music-landing.js`, `music-rooms.js`, `library.js` and `aumenu.js`; the sidebar, the Media hub card and the full-screen Now Playing's art all open it.

Server: `lib/music.js`, routes under `/api/music/`:

- `GET home` (stored lists at once; a list past its age is refreshed behind the answer), `GET detail?uri=`, `GET search?q=`, `GET player[?fresh=1]` (one `GET /v1/me/player`, kept 2.5 s), `GET art?u=` (Spotify image hosts only, disk cached, 30-day browser cache).
- `POST play {room, uri, ctx?, offset?, shuffle?}`, `POST move {room}`, `POST control {cmd, value?}` (pause, resume, next, previous, seek, shuffle, repeat), `POST volume {room, level}`. Bodies are exact; uris are validated by pattern.
- Starts: the room's Connect device (exact `CONNECT` name, then a normalized match) gets `PUT /me/player/play` with the exact uri (a song inside an album or playlist starts that context at the song). An Echo Spotify does not list (in the device list or as the active player) is woken with the fixed text `play my liked songs on Spotify` (Everywhere: `… on Spotify everywhere` to the first live Echo; v2.9.220: `play Spotify` made Alexa play the *song* titled "Spotify"), the device list is read once a second for up to 15 s, and the exact item replaces whatever the wake started. If it never appears the Echo is told `stop`. No title is ever spoken to Alexa. After the start, `/me/player` is read to confirm the device and item; a wrong one is replayed once.
- Transport goes to the active Connect device; when Spotify cannot take it (cooling down, no active device) the playing room's Echo gets `media_*` through Home Assistant. Previous past 4 s restarts the song. Pause in the Family Room or Everywhere hands the Denon back exactly as before; resume and starts ready it (beside the start, not before it).
- Volume: the Family Room is the Denon (capped at 0 dB, shown in dB, disabled while the receiver is off or unavailable); other rooms are their Echo.
- The old `/api/audio` transport and stop now go through the same Web API path when the session is on that Echo; `spotify_play` does too, unless Home Assistant's own Spotify entity is alive (then its Connect source path runs as before).
- Budget: playback calls (devices, play, transfer, player after an action, transport) are never held by the 30 s or hourly cap; they still count, and a Retry-After still stops everything. The old start polled devices every 300 ms, hit its own 20-per-30 s cap, and the follow-up play was blocked, which left the wake's random song playing.
- Live state: the page follows the Echos' Home Assistant state (pushed) and asks Spotify again when the playing room's title changes, plus every 12 s while playing (20 s paused, 45 s idle). Music an Echo plays that is not Spotify shows from the Echo's own state.

v2.9.220: Spotify device ids may contain `-` and `_` (Echo ids end `_amzn_N`); the old letters-and-digits check dropped every Echo from the list, so every start fell back to the wake. Devices still dropped are logged with the reason (never the id). `GET /api/music/speakers` lists what Spotify can reach now (names and rooms, no ids). The on-screen keyboard no longer rescales the app: `standalone.js` holds `--app-h` at the full height while a text field has focus and only the height dropped, and `--u` is computed from it. Play buttons are white (cards) or frosted glass (quick tiles); the accent is the app's gold.

v2.9.221: artist pages step down to the album page size Spotify accepts (10); the top of Home is Recently Played, the three playlists played last (starts from here and what the player reports, kept in `data/music-recent.json`, then the playlists Spotify's recent tracks came from); the sidebar keeps its height under the keyboard. v2.9.222: the mini player shows only while something plays (or a start is on its way), never paused or idle; the first Echo change after Music opens is noticed.

Screenshots at the tablet size on mock data: `CHROME_PATH=/usr/bin/chromium-browser node tools/music-shot.js <dir> home detail now speakers search`. Tests: `test/music.test.js`, `test/music-browser.test.js`.

## Media (v2.9.223)

The Media tab (`public/js/mediahub.js`, `public/css/media-hub.css`) is a landing page: a Media heading with a Now Playing pill, five photo tiles (Music, Movies, TV Shows, Live TV, Sports) in one row, then Continue Watching (movies and episodes from the owner's Plex On Deck, with progress), New Movies, New on TV and Browse (Favorites and the genre pills). It paints at once from the last answer kept on the tablet (`sh.media.hub.v1`) and refreshes from `/api/luma/hub`, which is served from memory while a fresh Plex read runs behind it. A tap on a movie opens its Movies details; a tap on a show or episode opens the show; Back returns to the hub. Shows and movies start loading on touch, before the tap completes.

TV Shows (`public/js/tvshows.js`) is built like Movies: the newest show as the hero, Continue Watching (the next episode to play), New This Week (the TV calendar from Luma; a tap finds the show in the library) and Recently Added, plus search and All TV Shows with sorts. A show page has the backdrop fading into the page, the logo or title, Resume / Play and Shuffle, season pills and the episode list; a season paints from Plex's quick answer and is filled with stills and plots when the full one lands. Playing goes through the same Where do you want to watch? picker and `/api/luma/play` and `/shuffle` as Movies. Routes: `/api/luma/hub`, `/tv/home`, `/tv/browse`, `/tv/search`.

Live TV and Sports keep their pages; their headers match (round glass Back, title-case title). Tests: `test/media-hub.test.js`, `test/media-v29145-browser.test.js`, `test/v29188-browser.test.js`.

v2.9.225, movie Details: full-screen and cinematic (no framed modal). The first screen is the movie: its backdrop edge to edge, melting into the app background at the left and bottom; the logo (or text title), one line of year, rating, runtime and the 4K / Dolby marks, ratings and genres, the plot, and a white Watch (Resume from <time> once started) with Trailer, low on the left; a round Back at the top left. Scrolling down: Cast (round photos with name and part), More Like This (`/api/luma/movie/<rk>/similar`, Plex's similar titles in the library; opening one and pressing Back returns to the first movie) and About (tagline, full plot, director, genres, two critics' quotes). The backdrop is decoded off screen and shown in one step; touching a movie reads its details, backdrop and logo ahead, so Details usually opens complete. The server now sizes every backdrop (about 120 KB instead of Plex's 3 MB 4K original): a sized request that Plex answered with its original is asked for again after 10 minutes instead of kept for good, and title logos are sized as PNGs.

## Home screen

Fixed 164x68 tiles on a wallpaper; wider screens add columns. At 1280x800 the page fits the viewport exactly and does not scroll: header with live date, time and weather (`weather.forecast_home`), status pills, Cameras, Scenes and Kitchen, ending at Kitchen. Kitchen has an All Off button in its header. The other rooms found in Home Assistant stay out of Home (`public/js/rooms.js` still discovers them for the side panel, which is still the skeleton). The Kitchen layout, the camera list and the sidebar items live in `public/js/layout.js`. Scenes and sidebar items are placeholders and call nothing.

Tapping a tile opens a popup for that device; no device tile quick-toggles. Every popup uses one shared header (`sheetHeader` in `public/js/sheet.js`, styled by `.sh-head.ctr`): the device name centered, with no X, no power button and no status line. A new device popup calls `sheetHeader(name)` and inherits it. Where on/off applies, the popup adds the same iOS-style switch (`toggleSwitch`, `paintToggle`) above its controls.

- **Light**: header, the switch, then a big vertical brightness slider (changes apply at once and are sent at most every 150 ms while dragging; moving it also turns the light on), color temperature swatches when `supported_color_modes` has `color_temp`, and color swatches when it has `hs`, `xy`, `rgb`, `rgbw` or `rgbww`. A light with no brightness gets the switch only. The popup follows the live state.
- **Fan**: header, the switch, and only what the entity advertises: a speed slider that snaps to `percentage_step` (`SUPPORT_SET_SPEED`), an oscillate button (`SUPPORT_OSCILLATE`), a direction button (`SUPPORT_DIRECTION`) and preset chips from `preset_modes` (`SUPPORT_PRESET_MODE`). A fan with only on/off shows the switch alone.
- **Thermostat**: see the v2.9.0 section (the Nest-style dial replaced this popup).
- **Switches, Do Not Disturb**: header and the switch. **Echo Show 10**: header only.
- **Camera**: opens the large view, which keeps its own X.

A tap outside any popup closes it and is swallowed, so the tile underneath is not activated: this covers the device popups, the camera view and the side panel (at any width). Escape also closes them. There is no swipe-to-close. Services used: `light.turn_on` and `turn_off`; `fan.turn_on`, `turn_off`, `set_percentage`, `set_preset_mode`, `oscillate` and `set_direction`; `climate.set_temperature` and `set_hvac_mode`; `switch` and other domains' existing on/off.

Assets: `public/img/wallpaper-blur.jpg`; `public/fonts/MSR.woff2` is the Material Symbols Rounded font subset to the icons in `public/js/icons.js` (`tools/subset-font.py` regenerates both); Inter is subset by `tools/subset-inter.sh`.

## Night mode

The app switches between day and night by itself from `sun.sun` in Home Assistant: `below_horizon` is night; `above_horizon`, `unavailable`, `unknown` or a missing entity is day. The server reads it from the Home Assistant websocket it already holds (the token never leaves the server) and keeps the mode in memory. `/` and `/index.html` are served with `data-mode="day|night"` on `<html>` and `Cache-Control: no-store`, so the first frame is already right; a change is sent to open pages as a `mode` event on `/api/events` (the snapshot also carries `mode`) and `public/js/mode.js` crossfades for about one second (instantly under `prefers-reduced-motion`). All night styling sits under `html[data-mode="night"]` in `public/css/app.css`; the day look is untouched. The service worker caches the page without `data-mode`.


Each camera tile picks its own path, using what Home Assistant reports for that camera (`camera/capabilities`, with the `frontend_stream_type` attribute as a fallback on older versions):

1. **WebRTC**, when the stream types include `web_rtc` (Google Nest cameras). The browser talks to this server over one websocket (`/api/webrtc`); the server runs `camera/webrtc/get_client_config`, `camera/webrtc/offer` and `camera/webrtc/candidate` against HA with its own token. Media goes straight from the camera's servers to the browser. Nest streams expire after about 5 minutes, so a tile opens a replacement session after 4 minutes and swaps it in once it plays; a failed or expired stream reconnects on its own.
2. **HLS**, when the stream types include `hls`. The server asks HA for the stream (`camera/stream`) and proxies the playlist and segments at `/api/hls/<camera>/...`, so HA's stream URL never reaches the browser. Plays natively in Safari.
3. **Still snapshot**, polled every 4 seconds, only when `camera_proxy` returns a real image. HA's generic placeholder (a small grayscale PNG), tiny images, and images identical across cameras are detected and never shown; such a tile shows the dark placeholder and no Live label.

Streams run only while the tile is on screen and the page is visible. `GET /api/camera/<id>/info` returns the chosen order for a camera. Every camera route is behind the same PIN gate as the rest of `/api`, the signaling websocket included, and only existing camera entities are accepted. `/api/health` reports `streams`, the number of open WebRTC sessions.

### Which cameras Home shows

`CAMERAS` in `public/js/layout.js` is a list of slots, each a list of camera ids in order of preference. A slot shows the first id that exists in Home Assistant (disabled entities do not exist); a slot with none is left out.

```js
export const CAMERAS = [
  ['camera.emmas_room_camera'],
  ['camera.mikey_cam'],
  ['camera.front_door_fluent'],
  ['camera.driveway_fluent'],
];
```

Home uses the `_fluent` cameras (v2.8.1; the 4K `_clear` streams flash and go black on the Fire). The Security popup has its own list, `SECURITY_CAMERAS`, which still prefers `_clear`.

Tile labels drop a trailing "Clear" or "Fluent" (`Front Door Clear` shows as `Front Door`). Cameras in the registry that are not listed (the telephoto and Living Room `_fluent` cameras) are not shown on Home.

### Large view

Tapping a camera tile opens a near full-screen sheet. It takes over the tile's own `<video>` and `<img>`, so it shows the same WebRTC, HLS or still session: no second stream is opened (Nest limits concurrent streams per camera), the tile keeps renewing and reconnecting as before, and closing the sheet hands the elements back to the tile.

### Rendering and streams

Home never rebuilds its grid. Each tile is created once and patched in place from its own entity (`public/js/tiles.js`), the pills and the camera strip are keyed and persistent, and a Home Assistant update for another entity touches nothing. Each camera keeps one `<video>`; its last frame is kept on a canvas layer underneath (`canvas.hold`), so a Nest session renewal (every 4 minutes, prepared off the page and swapped in only after its first frame), a reconnect or a new still crossfades instead of blanking.

### Startup log

Once per camera, the first time it is seen, one line:

```
[cam] camera.front_door_clear state=idle brand="" model="" supported_features=2 (stream) frontend_stream_type=absent capabilities=hls (ha) still=jpeg 1280x720 48211B sha=1a2b3c4d placeholder=no modes=hls,still
```

`capabilities=` is the stream type HA reports (`web_rtc`, `hls`, both, or `none`); `(ha)` means it came from `camera/capabilities`, `(attribute)` from the entity attribute. `modes=` is the order the tile tries. Only capability fields are logged, never the token or a camera `access_token`.

Cameras that appear after the server started (a new integration, a re-enabled entity) are handled without a restart: a `state_changed` event for an unknown entity or an `entity_registry_updated` event rebuilds the model, pushes a new snapshot to open pages, probes the camera and logs its line. A camera that was `unavailable` when first probed is probed and logged again when it comes back. To see which ids Home uses, look for the `[cam] camera.front_door_clear` and `[cam] camera.driveway_clear` lines (or their `_fluent` stand-ins), and check which tiles `GET /api/state` lists.

## Develop

```bash
npm test                 # server and client logic tests (Node built-in runner); browser tests run too when playwright-core and Chrome are available
npm run mock             # UI on http://localhost:8080 with the saved home snapshot (HA_MOCK=1, never contacts a real HA)
```

`HA_MOCK=1` serves `lib/fixtures/state.json`, a scrubbed `/api/state` snapshot of a real home, through the normal server pipeline, plus the other cameras of the real home: `front_door` and `driveway` in `_clear` and `_fluent` variants, the two telephoto cameras and `mikey_fluent`. Cameras serve real stills so the screen is useful. `HA_MOCK_CLEAR=both|front|driveway|none` picks which `_clear` entities exist (the missing ones make Home fall back to `_fluent`). `HA_MOCK_STREAMS=1` gives the new cameras the stream types the real ones report (`hls` for `_clear`, `hls` and `web_rtc` for `_fluent`). `HA_MOCK_CAMERAS=nest` gives the two Nest cameras the live shape instead (Google Nest, WebRTC only, placeholder still). `HA_MOCK_FAN=live|full|speed|minimal` sets what the Kitchen Table Fan advertises (default `live`: speed in 12 steps and the Normal, Natural, Sleep, Reverse presets; `full` adds oscillate and direction; `minimal` is on/off only). `HA_MOCK_COLOR_LIGHT=1` gives the Island Lights color temperature and color. The default fixture mirrors the live entity ids: `climate.main_floor` and `climate.upstairs`, three fans, a light group, and 278 media players of which 254 are `media_player.plex_*`. `HA_MOCK_ONOFF_LIGHT=1` makes the Island Lights an on/off-only light. `HA_MOCK_SUN=day|night|missing` sets `sun.sun` at start (without it the snapshot's own value, below the horizon, applies), and `kill -USR2 <pid>` flips it while the mock server runs. In tests the mock exposes `setSun('day'|'night'|'missing'|<state>)`. `node tools/import-state.js <state.json>` refreshes the snapshot.

Browser checks and screenshots need `npm i --no-save playwright-core` and a Chrome binary (`CHROME_PATH`):

```bash
npm run check:kitchen    # the Island Lights sheet toggles power optimistically and reverts on failure
npm run check:cameras    # camera tiles on the live Nest shape: WebRTC video, off-screen and hidden-page stops, no token in the browser
npm run check:ui         # full Home screen check: sizes, sheets, toggles, sidebar, cameras, clock, phone
node tools/day-diff.js <older-tree>   # renders the day Home and sheets from two source trees at 1280x800 and compares every pixel
npm run shots            # tablet and phone screenshots into shots/ (FRAMES=<dir> adds side-by-side comparisons); also the night shots and the crossfade strip
```

## Header pills, lists and All Off (v2.5)

Header pills (v2.8 shows only Main Floor, Second Floor, Lights, Music, Security; see the v2.8 section), each hidden when nothing real is behind it: Main Floor (`climate.main_floor`) and Second Floor (`climate.upstairs`, otherwise discovered by name: second floor, 2nd floor, upstairs), each showing only the current temperature (rounded, for example `71°`; no text when `current_temperature` is missing) and opening that thermostat's popup, where the setpoint lives; Lights (count of `light.*` on, groups and unavailable excluded) and Fans (same for `fan.*`), each opening a list of what is on with a switch per row and an All Off for that domain; Speakers & TVs (non-Plex `media_player` entities playing; every `media_player.plex_*` and unavailable player is excluded) opening a list with play/pause and volume per player; Security (the Home cameras) opening the camera view. Entity ids and match words are constants in `public/js/layout.js`; the counting rules are in `public/js/summary.js`. Pills are built once and patched in place.

`POST /api/off` takes `{scope: 'lights' | 'fans'}` and turns off every non-group light or fan that is on. There is no Kitchen scope (a `kitchen` scope is a 400) and no Kitchen All Off button. Repeated taps within a short window are coalesced into one run. The same-origin check and the remote gate apply as for `/api/service`.

### Kitchen pill and group popup

The Kitchen pill reads `<n> On` while any Kitchen light is on, else `Off`, and opens the standard light popup for the Kitchen lights as a group (centered `Kitchen`, brightness slider with the percent inside, color balls, toggle). The source (`lib/kitchen.js`, mirrored in `public/js/summary.js` and checked for drift by a test) is, in order: a Home Assistant `light.*` whose `entity_id` attribute lists members, whose id or name contains `kitchen` and whose members are all Kitchen lights, used directly (one call to the group entity); else a virtual group of exactly `KITCHEN_LIGHTS` (`light.kitchen_table_light`, `light.kitchen_island_lights`, a constant in `lib/kitchen.js` and `public/js/layout.js`). Virtual group: power goes to every available member, brightness only to members that support it, color temperature and color only to members that support them (the row shows when any member does), and the slider is the average brightness of the members that are on (0 when all are off). `POST /api/kitchen` takes `{action: 'power', on}`, `{action: 'brightness', pct}`, `{action: 'color_temp', kelvin}` or `{action: 'color', hs}` and nothing else (no entity ids), sends only `light.turn_on` and `light.turn_off` to the group or members, and answers 409 when no member supports the requested control. `fan.kitchen_table` is never touched. `HA_MOCK_KITCHEN_GROUP=none` removes the mock's `light.kitchen_lights` group so the virtual path can be seen.

### Popup layout

Every device popup (lights, the Kitchen group, fans, generic, future) shares one order: centered name, the main slider, the secondary row (color balls, or fan function buttons and presets), then the on/off toggle centered below everything (option a: slider, secondary row, toggle). On/off-only devices show the name and the toggle. The thermostat is unchanged: dial, stepper and its mode buttons including Off, no toggle.

Color temperature is a row of round swatch balls, tinted from warm amber to cool white across the entity's kelvin range, with no text (each has an `aria-label` only) and a subtle ring on the nearest to the current value; lights with hs, xy or rgb support get five hue balls in the same style (`light.turn_on` with `hs_color`). Night mode dims the swatches slightly.

## Whole Home Audio (v2.6)

The Music pill opens a popup for the Echos (official `alexa_devices` integration). Rooms and entity ids are constants in `public/js/layout.js` (`AUDIO_ROOMS`) and `lib/audio.js` (`ROOMS`, kept equal by a test): Living Room `media_player.family_room_echo`, Kitchen `media_player.kitchen_kitchen_echo_show_10`, Office `media_player.office_show_2`, Basement `media_player.study`, and Family Room · Denon `media_player.family_room_echo_dot` (the Echo Dot that feeds the receiver `media_player.denon_avr_s760h`). Unavailable devices are hidden.

- Room picker: single-select, Everywhere or exactly one room, nothing preselected, Play disabled until a choice; the last choice is kept in `localStorage` (`sh.audio.room`).
- `POST /api/audio` takes an action and ids only: `{action: 'play', room}`, `{action: 'stop', room?}`, `{action: 'volume', entity, level}`, `{action: 'transport', entity, command}`. Any other key or value is a 400. The server builds the text from three fixed templates: `play music on Everywhere`, `play music on <allowlisted device name>`, `stop`, and sends them with `alexa_devices.send_text_command`. The `device_id` is resolved from the entity registry (`config/entity_registry/list` already held, else `config/entity_registry/get`) and is never hard-coded. Everywhere is issued through the first live device of `ISSUERS`; a single room is issued to that same device.
- The Denon is switched on and put on `CBL/SAT` (after the text command; `turn_on`, a bounded wait, then `select_source`) only for Everywhere or the receiver room. The source it came from is remembered in server memory when it was not `CBL/SAT`. Stop sends `stop` to the device that was started (Everywhere: its issuing device; `media_stop` is used only if the text command fails) and restores the remembered source only while the Denon is still on, still on `CBL/SAT`, and a source was remembered from this app's Play.
- Play and Stop run one at a time; the same request while one runs joins it. The button shows a pending state and returns to Play, with no success shown, if the request fails.
- Volume (`volume_set`) is allowed on the five Echos and the Denon; transport (`media_play`, `media_pause`, `media_play_pause`, `media_next_track`) on the Echos only and only while `supported_features` advertises the bit (PAUSE 1, NEXT_TRACK 32, PLAY 16384), read on every update.
- Pill rule: `Playing` when any live Echo's state is `playing`, or the Denon's state is `playing` or `on` with source `CBL/SAT`; otherwise `Idle`. Hidden when no Echo is live.
- Now-playing card (centered below Play/Stop): artwork, title, artist, optional album, and play/pause and next only when the advertised bits allow. It follows the chosen room when that room has media, else the first live Echo that is playing. Hidden when nothing has a `media_title`. Artwork goes through `/api/media/<entity_id>?v=<hash of entity_picture>` (server-side fetch with the HA token, behind the PIN gate, `private` 5 minute cache) and crossfades on two stacked images without replacing elements.
- The Speakers & TVs pill shows `title · artist` (truncated) when exactly one player is playing, else the count; its list rows show title and artist.
- Mock: `alexa_devices.send_text_command` plays on the named Echo (Everywhere starts every live Echo), `stop` stops it, and a playing Echo advertises PLAY, PAUSE and NEXT on top of the idle 5644.

### Starting audio (v2.6.2)

Play (and a playlist or recent on a room) opens a transfer window on the server (`lib/audio.js`). It closes when the target Echo's own `media_player` reports `playing` (Everywhere: any Echo), or after 30 seconds. While it is open nothing may pause: `stop`, `transport` with `pause` or `play_pause`, and the generic `media_pause` and `media_play_pause` on the Spotify entity or an Echo (`/api/service`) answer 409 `Starting` without calling Home Assistant. Spotify reports `playing` as soon as `media_play` is acknowledged, before the Echo does; that state is stale for this purpose.

For a single Echo on the Spotify path the server sends `select_source` and the Alexa text command in parallel (`play Spotify`, or `play <title> on Spotify` for a selection, the title only from the server's own browse result, sanitized), then `media_play` (or `play_media` for a selection) once. If the Echo has not reported playing 6 seconds later the same text command is sent once more; there are no other retries. The Alexa-only path (no Connect device) is retried the same way. Everywhere sends no per-Echo kick.

The popup shows `Starting…` on the Play control (and a pulse on the chosen room) immediately, until the chosen Echo reports playing; the card's pause is disabled meanwhile. After 30 seconds without it the control returns with a short error state. The state is kept across closing and reopening the popup.

Every action logs one `[audio]` line: `play room=<id> target=<entity> calls=<service names> ack_ms=<ms to HA ack> playing_ms=pending`, then `play room=<id> target=<entity> playing_ms=<ms>` (or `timeout after <ms>ms`, `retry=text after <ms>ms`, `superseded`, `failed`), `stop ...`, `transport ...`, and `... blocked: a start is in progress`. Lines carry entity ids, call names and milliseconds only, pass through the token redaction, and never include device ids or command text. Volume changes are not logged (a slider drag would flood the log). `HA_MOCK_ECHO_START_MS` delays (or, negative, prevents) the mock Echo from starting.

### Spotify (v2.6.1)

The official `spotify` integration exposes one player, `media_player.family_room_bosley_spotify` (`lib/spotify.js`, `lib/audio.js`). Everything about it is read from the entity on every update and nothing is assumed: with no Connect session it advertises only SELECT_SOURCE (2048), has no `source_list`, no media and no volume, and the popup shows nothing of Spotify and Play uses the Alexa path.

- Transfer: with a non-empty `source_list` and SELECT_SOURCE, the picked room maps to a Connect device by this explicit table (`CONNECT` in `lib/audio.js`): `Family room Echo Dot` for the Family Room Echo Dot (`media_player.family_room_echo_dot`, the receiver room), `Living Room Echo` for `media_player.family_room_echo`, `Kitchen Echo Show 10` for `media_player.kitchen_kitchen_echo_show_10`, `Office Echo Show 8` for `media_player.office_show_2`, `Basement Echo Dot` for `media_player.study`. A normalized-name match (case and punctuation ignored, names under 5 characters never match by containing) is only the fallback when the exact name is not in the list. Play for one room is `select_source` to the mapped name (with the Alexa kick, see Starting audio), then `play_media` for a selected playlist or recent (id from the server's browse cache) or `media_play` (only if PLAY is advertised and it is not already playing). Everywhere is not a Connect source today: if an `Everywhere` source appears in `source_list` it is used with `select_source`; otherwise the server sends `alexa_devices.send_text_command` with `play <selection title> on Spotify on Everywhere` (or `play music on Everywhere` with nothing selected). The title is only ever a title the server itself returned from `browse_media`, looked up by item id, stripped to letters, digits, spaces and basic punctuation and capped at 60 characters; the browser never sends text. No list or no match falls back to the Alexa text path. The Denon `CBL/SAT` step still applies for Everywhere and the Family Room Echo Dot on every path. Stop pauses Spotify (PAUSE bit) after a Spotify Play, and restores the Denon source as before.
- Playlists and recents: only while BROWSE_MEDIA (131072) is advertised. The server calls the websocket `media_player/browse_media` on the Spotify entity (top level, then a "recently played" or "playlists" child; at most 8 playable items) and caches the result for 20 seconds. The browser gets opaque keys, titles and `/api/spotify/thumb/<key>` URLs, never media ids or source URLs. Selecting a chip posts `{action: 'spotify_play', item, room?}`; the server maps the key back to the id and type it tracked from its own browse result (an unknown key is a 400 before Home Assistant), transfers to the picked room when it maps, then calls `play_media` (PLAY_MEDIA 512 required, else 409). Without a picked room, or when the room has no Connect device, it plays where Spotify already is.
- Now-playing: the card prefers Spotify while its state is `playing` or `paused` with a title; previous, play/pause and next each appear only if PREVIOUS (16), PAUSE/PLAY and NEXT (32) are advertised, re-read on every update. There is no Spotify volume slider anywhere in the popup (Spotify Connect volume is separate from the Echos); the per-room sliders use the Alexa entities. `/api/audio` accepts Spotify for `transport` (including `previous`), `spotify_play`; Echos keep their four transport commands. A generic `select_source` on the Spotify entity must name a source in its current `source_list`. `play_media` is not in the generic `/api/service` allowlist.
- Art: `/api/media/<spotify entity>` and the thumbnails fetch only `https://i.scdn.co/...` (no redirects, no port, no credentials) or Home Assistant's own `/api/` and `/local/` paths, with the token added server-side. Other players keep the existing public-https rule.
- The Music pill reads `Playing` while Spotify is playing too. Speakers & TVs counts Spotify as a player unless another listed player shows the same title (it then mirrors that device).
- Mock: `HA_MOCK_SPOTIFY=playing|paused|idle` starts an active session (Living Room Echo, Family room Echo Dot, Everywhere, Denon AVR-S760H as Connect devices, all bits, a browse tree with ten recents and three playlists); unset is the idle shell.

## Library, search and Now Playing (v2.7)

The Whole Home Audio popup is rebuilt around artwork. Top row: the rooms as pills (single-select, same remembered choice) with Play, Stop or Starting… beside them. Below: the now-playing card, a search field, the library tabs (Playlists, Recently Played, Artists, Albums, Podcasts, Volume) and a grid of artwork tiles. Tapping a tile opens Play To (v2.7.1, below); Play there starts it through the v2.6.2 start path (`{action: 'spotify_play', item, room}`; nothing else leaves the page). The Volume tab holds the per-speaker sliders; without a Spotify library the sliders are simply shown.

- Server (`lib/spotify.js`, `lib/app.js`): `GET /api/spotify/library` lists the sections that exist, `GET /api/spotify/library/<section>` returns one section's tiles (at most 48), `GET /api/spotify/search?q=` searches. Sections are matched to the top-level folders of `media_player/browse_media` by title (the user's own `Playlists`, not `Featured`, `Top` or `New Releases`). Every item is an opaque 12-hex key plus a sanitized title (control characters and `<>` removed, 60 characters), a kind, and `/api/spotify/thumb/<key>`; media ids, URLs and the token never reach the browser. All library calls need BROWSE_MEDIA (131072) and are no-store.
- Search: when the entity advertises SEARCH_MEDIA (1048576) the query (cleaned, 2 to 60 characters) goes to `media_player/search_media`; otherwise, or if that call fails, the server filters the browsable library by every word of the query. The live Spotify entity does not advertise SEARCH_MEDIA, so live search filters the library (playlists, recents, artists, albums, podcasts the integration lists).
- Now Playing (`public/js/nowplaying.js`, `public/js/playing.js`): when any room's Echo or Spotify is playing, a mostly full-screen overlay covers Home: large artwork over a blurred copy of itself, title, artist, the rooms that are playing (tap to open Whole Home Audio), previous, play/pause, next, and a volume slider when exactly one room plays. It goes away with the close control, a tap outside the panel, a swipe down, or Escape, and then stays away for the whole playback session: track changes, pause and resume do not raise it. A session ends 8 seconds after nothing is playing or paused; a new playback start, or starting something from Whole Home Audio, raises the overlay again. While it is away, a mini-player (artwork, title, play/pause, next) sits at the bottom of Home; tapping it reopens the overlay. Audio that is only paused at load shows the mini-player, not the overlay.
- Nothing blinks: the overlay, the mini-player and the popup are built once and patched in place; artwork crossfades on two stacked images; the play/pause button holds both icons and swaps by attribute.
- Mock: `HA_MOCK_SPOTIFY_SEARCH=1` also advertises SEARCH_MEDIA; the browse tree has Featured Playlists, Playlists (6), Recently played (10), Artists (8), Albums (10) and Podcasts (3).

## Catalog search, Play To and receiver prep (v2.7.1)

### Spotify Web API (catalog search)

The backend can search all of Spotify (tracks, albums, artists, playlists, podcasts) with your own Spotify developer app. Authorization Code with PKCE: only the client ID, no client secret.

1. Create an app at https://developer.spotify.com/dashboard and add the redirect URI `https://smarthome.tflixapp.com/api/spotify/callback` to it.
2. Put the Client ID in `.env` as `SPOTIFY_CLIENT_ID` and restart. Without it nothing changes: search stays on the v2.7 library search.
3. Open `https://smarthome.tflixapp.com/settings` from a phone or browser (behind the PIN), open Media, and tap Reconnect Spotify. The same control also appears in Music when edit scopes are missing. Start the sign-in on that public host, the same one the redirect returns to.

- Scopes (as of v2.9.29): `playlist-read-private`, `playlist-read-collaborative`, `user-read-currently-playing`, `user-read-playback-state`, `user-modify-playback-state`, `playlist-modify-public`, `playlist-modify-private`, `user-library-read`, `user-library-modify`, `user-follow-read`, `user-follow-modify`. Catalog search itself needs none. A token issued before the library-edit scopes needs Reconnect Spotify once. `SPOTIFY_MARKET` (default `US`) is the market used for results.
- Routes (all behind the PIN gate): `GET /api/spotify/web` (configured and connected, nothing else), `POST /api/spotify/connect` (same-origin only; returns the Spotify sign-in URL and the page navigates to it), `GET /api/spotify/callback`. State and the code verifier stay on the server, single-use, 10 minutes. The access token is held in memory only; the refresh token lives in `SPOTIFY_TOKEN_FILE` (default `data/spotify.json`, `/app/data/spotify.json` in the container) with mode 0600, written through a temp file and renamed. Tokens are never sent to the browser, logged or committed.
- Persistence: the container has no volume, so without the `./data:/app/data` volume in `docker-compose.yml` (its own commit, `OPS-APPLIES`; also shipped as `docker-compose.volume.patch`) the token file lives in the container's writable layer and survives a restart but not a recreate (`docker compose up --build`); Connect once again after that.
- Search results are grouped (Songs, Albums, Artists, Playlists, Podcasts) with artwork; artwork comes through the existing server image proxy, which only fetches Spotify image hosts. A 429 waits out a short Retry-After once, otherwise a cooldown stops further calls until it passes; a 401 refreshes the token once. If the catalog call fails for any reason, or there is no token, search is the v2.7 library search.

### Play To

Tapping any tile or catalog result opens a centered Play To picker over the popup: Everywhere or one Echo, single-select, opened on the last speaker a start was sent to (remembered on the device). Nothing plays until Play is tapped in it; tapping outside it or Escape closes it. Routing is unchanged: Spotify `select_source` then `play_media` for a Connect speaker, the Alexa text command for Everywhere.

### Receiver prep

For the Family Room Dot and Everywhere, before anything starts: if `media_player.denon_avr_s760h` is off it is turned on, its source is set to `CBL/SAT`, and the server waits (polling HA, about 10 seconds) until it reports on and `CBL/SAT`. If it never does, playback continues anyway, with no error shown. The receiver is never turned off by the dashboard, and the old restore of the receiver's source on Stop is gone (there was never an auto-off). Optional Harmony path: set both `HARMONY_REMOTE_ENTITY` and `HARMONY_AUDIO_ACTIVITY`; the remote is skipped if it is already in that activity, otherwise `remote.turn_on` is called with it, and the Denon is still verified on `CBL/SAT` afterward. Unset is the direct path. The `[audio]` log line says which path ran (`direct` or `harmony`).

## v2.7.1.1 and v2.7.2

### Connect Spotify and the search shell (v2.7.1.1)

Connect Spotify, the search field, the chips and the results area show whenever `/api/spotify/web` says the Web API is configured, whatever state the Spotify entity is in (idle with only SELECT_SOURCE, unavailable, missing). Sign-in and catalog search are pure Web API. Library browse still needs BROWSE_MEDIA, so without it the chips show only Volume.

### A start must actually play (v2.7.2)

Playback of a catalog or library item to a room that has a Spotify Connect device is now verified before the server answers (`lib/audio.js`, `spotifyPlay`):

1. `select_source` to the room's Connect device, then `play_media` for the item. **No Alexa text command is sent on this path.** The earlier sequence sent `play Spotify` to the Echo in parallel; that command can take the Echo's own Spotify session over and pause what the transfer started, which fits the live pause seconds after a start with no app call behind it.
2. The start counts as playing only when the target Echo's own `media_player` reports `playing`, or the Spotify entity reports `playing` with `source` equal to that room's Connect device **and** that state arrived after the start began (a different state object than the one captured when the start opened). Spotify's state from a prior session (still playing, or paused on another device) is never evidence.
3. If neither shows within `verifyMs` (4 seconds), `media_play` is sent once on the Spotify entity (only if PLAY is advertised), then the same check runs again for 4 seconds.
4. Still not playing: the request answers 502 `Not playing`, the window closes, and the browser shows a plain `Failed` state (the Play control in the popup and in Play To, about 3.5 seconds) instead of Playing.

Every step logs its timing: `[audio] spotify_play room=<id> target=<entity> step=<select_source|play_media|verify|media_play|verify_after_media_play> ms=<step ms> at_ms=<ms since the start> [result=playing via=echo|spotify | result=not_playing spotify=<state> source=<set|none>]`, then `... playing_ms=<ms> via=<echo|spotify> calls=<names>` or `... failed: not playing on the target after <ms>ms`. A success answers `{"ok":true,"playing":true}` and the popup clears Starting… at once.

Plain Play (no item) and Everywhere keep the v2.6.2 path and window (the target Echo's own report closes it).

### Album, playlist and artist views (v2.7.2)

Tapping an album, playlist or artist (in results or in the library) opens its view inside the popup instead of Play To: Back, the cover, the title, and **Play All** stay above a scrolling list. Albums and playlists list their tracks; an artist lists its albums (top songs were removed from Spotify's API in Feb 2026; an album opens its own view; Back climbs one level at a time and restores the results' scroll position and query). Songs and podcasts still go straight to Play To. Both Play All and a track tap go through the Play To picker on the last-used speaker and play only on Play.

- Server: `GET /api/spotify/detail/<key>` (behind the PIN gate, key of an item the server returned). With a Web API sign-in it calls `albums/{id}/tracks`, `playlists/{id}/items` and `artists/{id}/albums` (v2.8.2) (market from `SPOTIFY_MARKET`, 60 second cache); the token stays on the server and the browser gets keys, titles and `/api/spotify/thumb/<key>` only. Without one, or if the call fails, it browses the integration's tree (`media_player/browse_media` on the item). Null, local-file and episode entries in playlists are skipped.
- Playing a track from an album or playlist sends `play_media` with the track URI and, as `extra`, `{context_uri: <album or playlist>, offset: {uri: <track>}}`. The Home Assistant Spotify integration plays the track URI it is given and does not read `extra`, so today the track plays on its own; starting the album or playlist queue at that track needs the Web API playback scope (`user-modify-playback-state`), which the sign-in does not request. Play All plays the album, playlist or artist itself.
- Mock: the mock Spotify serves the four detail endpoints (with nulls and a local file inside the playlist), and the mock Home Assistant browses inside albums, playlists and artists. `spotifyPlays: false` makes the mock Spotify take play_media and media_play without ever playing.

### On-screen keyboard (v2.7.2)

The search field keeps `enterkeyhint="search"` and never takes focus when the popup opens. The keyboard is dismissed (the field is blurred) by Enter or the Search key; a result opening its album, playlist or artist view; Play To opening (and closing it does not return focus to the field); any touch or press outside the field and its Clear button; and scrolling the results (results replacing each other while typing do not count). With the keyboard up, the `visualViewport` API fits the popup to the visible area above it (iPad and phones, including iOS moving the visual viewport): the now-playing card steps aside, the search field and the results area stay on screen while typing, and the popup grows back about 0.3 seconds after the keyboard goes so the tap that dismissed it still lands.

## v2.7.3: the Music redesign

The popup follows the approved mockup (`audio-C`): a search-first shell with no title bar and nothing else above the search field. The header pill and the popup (its accessible name) are called Music, no longer Whole Home Audio.

- **Shell**: a 60px search field with a 56px close control (and Back while a query or a view is open), then six 56px chips (All, Songs, Playlists, Artists, Albums, Podcasts), the results area, and a docked 88px mini player. The shell is the same whether or not anything is typed, and whether or not Spotify is connected; without a library the results area is simply empty. Connect Spotify sits beside the search field when the Web API is configured and not signed in.
- **Nothing typed**: his playlists first, then Recently Played, as 64px rows in two columns (one column on a phone). The chips filter library browse: Playlists, Artists, Albums, Podcasts, and Songs (the songs among Recently Played).
- **Typed**: a Top Result card (the best title match, with a 64px play button) and mixed rows below it, each row labeled `Song · Artist`, `Album · Artist`, `Playlist`, `Artist`. A chip narrows the results to that kind. One character is not a search.
- **Play To**: the ⋯ on a row (or the Top Result's play button) opens a speaker popover beside it: one 56px option per speaker, single-select, the last-used speaker checked, nothing checked on first use, Everywhere never preselected. A tap on a speaker is the one explicit action and starts the item there through the v2.7.2 start path (`{action: 'spotify_play', item, room}`; ids only). The popover closes on a tap outside it, on Escape, and once the start is accepted. Opening it plays nothing. An album, playlist or artist row opens its view (v2.7.2) instead; Play All there opens the same popover.
- **Mini player**: art (a note tile when there is none), title, artist and room, previous, play/pause and next only where the player advertises them, one volume slider, and Stop. Starting… and Failed show here with the speaker named. The slider moves every Echo that is playing (the one Echo the player follows when none is). Stop sends `{action: 'stop'}`. Tapping the art and title opens the full-screen Now Playing and closes the popup. Idle, it reads Not Playing and is inert. While the on-screen keyboard is up it makes room for the results.
- **Artwork**: real art from Home Assistant or Spotify through the v2.7.1 art proxy (`/api/spotify/thumb/<key>`, `/api/media/<entity>`); a missing or failing image becomes a clean placeholder tile, never a broken image.
- **Removed**: the room pills, the plain Play button, the per-room and Denon volume sliders and the in-popup now-playing card. The server keeps the `play` and `volume` actions; the popup no longer sends them.
- **Icons**: the icon font does not carry the mockup's glyphs, so the new ones are inline SVG (`public/js/aicons.js`).

## v2.7.4: one list of C rows when nothing is typed

With no query, the results area lists his playlists (and Recently Played) as a single column of the same 64px C result rows used for search results, under the same section heading. The two-column arrangement of v2.7.3 is gone. Service worker cache `smarthome-shell-v15`.

## v2.7.5: Family Room volume, the room pill, album from the art

- Volume: with the Family Room as the only target the slider drives the Denon (`media_player.denon_avr_s760h`, `AUDIO_DENON` in `public/js/layout.js`, `DENON` in `lib/audio.js`) with `volume_set`, its position is the Denon's `volume_level`, and the Echo Dot's own volume is never touched. Other rooms and Everywhere keep Echo volume. The slider never switches the Denon on or off; with the Denon off or unavailable it is disabled and nothing is called (`volumeRoute` in `public/js/playing.js`).
- The current room name and icon sit centered above the volume bar in the mini player and Now Playing, as a pill. It opens a centered room picker (the Play To list component with `center: true`): Everywhere, every room, then groups that already exist (names the Spotify entity lists in `source_list` that contain "group", and `media_player`s that declare `group_members`). Single select, the active room carries an accent ring and a check, a tap outside closes it, and it closes only on verified success.
- A pick is `{action: 'spotify_play', item: 'current', room}`: the same server path as Play To. A Connect device is a `select_source` transfer; anything else (Everywhere without a Connect source) is re-issued through Alexa by the playing playlist, album or track name, with the Denon prepared and the old device paused first. `item: 'current'` never sends `play_media`.
- Everywhere is only success when it is real: after the old device is stopped, more than the Echo that was asked must newly play, or `media_player.everywhere_2` must reach playing. A device that was already playing before the request never counts. Otherwise the server answers 502 `Not playing`, the picker shows Failed and the label stays on the room that really plays. Everywhere is disabled while `media_player.everywhere_2` is unavailable.
- `GET /api/spotify/now` returns the playing track, album and playlist as keys (the Web API `currently-playing`, needing `user-read-currently-playing`; without it the album comes from the playing track's catalog entry). The art in Music and the mini player opens that album through `/api/spotify/detail/<key>`, else its playlist; with neither known nothing happens. The title area still opens Now Playing.

## v2.7.6: low-end performance pass (Fire HD 10)

Client only: no `server.js` or `lib/` change, no new route, `Dockerfile` and compose unchanged.

- Pressed state: `public/js/press.js` marks the element under a finger with `data-pr` on `pointerdown` (tiles, pills, buttons, rows, chips), so the press shows within a frame instead of waiting for the browser's `:active` delay. It is cleared on release, cancel or a move past 8 px, so scrolling never leaves a press behind. The viewport meta and `touch-action: manipulation` already remove the 300 ms click delay.
- No `backdrop-filter`, no CSS `filter`, no large shadows anywhere. Sheets, scrims and the sidebar are flat fills tuned to the old blurred look; night mode darkens the wallpaper with an overlay instead of a filter; the Now Playing backdrop is the album art shrunk onto a 48 px canvas once per track (`blurredBackdrop` in `nowplaying.js`).
- Motion: only `transform` and `opacity` animate, popups take about 100 ms, `will-change` is gone, the day/night switch is instant, and idle animations and timers stop (the clock only ticks while the page is visible).
- Popup code loads on demand (`public/js/lazy.js`): the first screen needs 86 KB of script instead of 177 KB; the popup modules are prefetched in idle time 3 s after load. The art decoder (`art.js`) limits concurrent decodes.
- Cameras (`cameras.js`): a stream is open only while its tile is on screen, no popup, sheet or Now Playing view covers it, and the tab is visible; the large camera view keeps its own stream. A covered or scrolled-off tile waits 2 s before it stops (so a popup that opens and closes does not reconnect) and keeps its last picture; a hidden tab stops at once.
- State events from `/api/events` are coalesced per frame (`store.js`) and only the tiles whose entity changed repaint.
- Measure with `node tools/perf.js --label after --out after.json --runs 3` from a checkout (Chrome at 6x CPU throttling against the fixture server) and `node tools/perf.js --compare before.json after.json` for the table.

## v2.9.126: button cooldown in minutes, 30 by default

- Settings → Buttons shows and edits the cooldown in minutes (0 to 1440; 0 turns it off). It is still stored as cooldownSeconds; cooldownMinutes is accepted on save and /api/buttons reports both. The default is 30 minutes (1800 seconds) instead of 5. Service worker cache v157.

## v2.9.125: add favorites from the Favorites page

- On Favorites (Videos), the search bar reads "Search TV Shows" and searches Plex TV shows only, with the same Plex search as Settings → Favorites, never Luma. Results are poster tiles in the Favorites grid; a show already saved carries an In Favorites mark. Clearing the search (or Back) brings the saved Favorites grid back.
- A result's poster opens the Option 3 popup (backdrop, poster, logo or title, year): Add to Favorites (cream) and Go to Show, or Remove from Favorites and Go to Show when it is already saved. Adding or removing saves at once through POST /api/favorites ({op, rk, title}), which changes only favorites.items, never duplicates, and needs the same origin and, remotely, a PIN session.
- Search everywhere else (Movies, Libraries, genres) is unchanged: Luma's search, "Search Movies and TV", a tap opens the title. Saved Favorites posters keep Party Mode / Go to Show.
- A failed read no longer leaves an unhandled promise rejection behind (media.js api()). Service worker cache v156.

## v2.9.124: a tall brightness slider in the light picker, and one room picker everywhere

- The light picker (a light's icon in All Lights) has a much bigger brightness slider: 108 by 520 px, about the color circle's height, centered beside it and clear of DONE, in both the full picker and the brightness-only one. A tap sets the level where it lands and a drag follows the finger (never below 1%); it still sends light.turn_on with brightness_pct, throttled as before. The sun sits at the bottom and stays visible over the fill.
- Every TV room picker uses the Favorites look from v2.9.123 through one shared module (roompick.js): a header with the backdrop, the poster (or a channel's logo), the action and what it plays, then one button per room with a cream icon square, the name and an arrow. Watch (shows and episodes), Play (movies), Shuffle, Party Mode, and Live TV's Watch on TV. Service worker cache v155.

## v2.9.123: Favorites popups with the show's backdrop and real buttons

- Tapping a favorite opens a sheet with the show's Plex backdrop as a header, its poster, its logo (the title when there is none) and year, and two pill buttons side by side: Party Mode (cream) and Go to Show. Party Mode's room picker uses the same header (poster, Party Mode and the show name) with one button per room: a cream room-icon square, the name and an arrow. Backdrop and logo come from the show's detail (read ahead on touch) and fade in. Still centered, closed by a tap outside. Service worker cache v154.

## v2.9.122: Favorites in Video Home, and Favorites and Buttons in Settings

- Video Home has a Favorites pill at the front of the genre pills (same italic pill). It opens the shows saved in Settings as Plex poster tiles (`GET /api/favorites`: title, year and poster from Plex metadata; the saved title stands in if Plex is slow). Tapping a poster opens a centered popup, closed by a tap outside, with Party Mode and Go to Show. Go to Show opens the show's detail page. Party Mode opens the room picker and shuffles the whole show there through `POST /api/luma/shuffle`, the same `luma.shuffle` the Blues button uses (Luma play queue with shuffle, then `/api/player/play` with the room's device and service).
- Settings has a Favorites section (search Plex TV shows with `GET /api/favorites/search`, add, order, remove; stored as `settings.favorites.items` `{ rk, title }`) and a Buttons section that edits each `settings.buttons` entry: room (Luma rooms), show (Plex search, which also saves the show's rating key) and cooldown seconds. The button handler reads these on every press, and the cooldown is measured with the current setting, so changes apply without a restart. Service worker cache v153.

## v2.9.121: the Blues button keeps the first press and ignores the rest for a cooldown

- The first press of the Blues button starts the shuffle. Further presses while it is starting (the TV wake can take 10–40 seconds), and for five minutes after a successful start, are ignored and logged. If the start fails, the wait drops to 15 seconds so a retry can work. The wait is `cooldownSeconds` on each entry in `settings.buttons` (default 300), so a later Settings page can change it. It lives in the button handler's memory and resets if the container restarts. Service worker cache is unchanged.

## v2.9.120: Blues Shuffle uses Luma UI play-queue and play body, including wake

- The Blues button still picks a random season, then calls luma-test the way the Luma Shuffle button does: POST /api/plex/playqueue, then POST /api/player/play with the same fields the UI sends, including the room device host as client_ip. That play route turns the TV on and launches Plex. Service worker cache is unchanged.

## v2.9.119: the Blues button shuffles a random season of Blue's Clues & You! in the Living Room

- A short press of the Zigbee button named Blues in Home Assistant starts a shuffled season of Blue's Clues & You! on the Living Room TV, using Luma test's existing Shuffle path. Room and show are settings (`settings.buttons`), so a later Settings page can change them. The original 1996 Blue's Clues is not in the library; this uses the 2019 series that is. Service worker cache is unchanged.

## v2.9.118: the room page TV keeps its picture while the progress bar ticks

- v2.9.117 stored the elapsed time on the room TV card as `data-pos`. The one-second progress tick selected that attribute and wrote the clock into the card, which cleared the picture, the chip and the title. The card now keeps the time as `data-tv-pos` / `data-tv-dur`, and the tick only updates the bar and the times inside it.
- Routes: none added.

## v2.9.117: the source next to Playing, the progress bar in the TV

- The source badge (the Plex chevron, another app's icon, or the app's name) no longer sits in a dark box on the TV picture. It sits just to the right of the Playing, Paused or Off chip, vertically centered with it, with no box behind the Plex icon.
- A slight dark gradient covers the bottom of the TV picture (about the bottom 28%, fading to 55% black). The progress bar, with the elapsed and total times, sits inside the TV over that gradient, inset from the edges. The title and the year and runtime line are centered under the TV.
- The room page's TV and the remote panel share this layout. The room page moves the state chip above the TV so the source can sit beside it, and the title under the TV; the picture stays vertically centered on the switch plate.
- Routes: none added.

## v2.9.116: every Home Assistant area is a room

- Why Master Bedroom was missing: Settings > Rooms, the sidebar and the room pages listed only areas with at least one light, fan or switch (a room is a switch plate). The Master Bedroom area has only a TV, a thermostat and sensors, so it was dropped; so were Bedroom, Everything, Lawn, WLED, Upstairs Hallway and Emma's Room. An area with no entity at all also had no room because the model only made a group for areas that something was filed under.
- Now each area is a room (`buildModel` adds an empty group for an area nothing is filed under; `roomChoices` and `roomCatalog` no longer skip a room with no switches). A room with no switches has no plate: its TV is centered on the page (`.rtv-solo`), and it opens the same remote.
- New areas join the end of the saved room order. An area with no entity of any kind starts turned off (Settings turns it on); `adoptAreas` runs once per area, so nothing already saved (order, hidden rooms, names, entities, Whole Room) changes.
- The Master Bedroom TV is one device: `media_player.chromecast` (Android TV Remote, "Master Bedroom TV", `remote.chromecast`, which Home Assistant files under Foyer) and `media_player.android_tv_192_168_1_168` (ADB, in the Master Bedroom area), mapped to the Master Bedroom by default. Its remote now has the D-pad, Home, Back, Menu, volume keys and the app tiles even while the Plex "Smart TV" is playing.

## v2.9.115: the Living Room remote uses its Android TV Remote entries

- The Living Room TCL is now one device of three entries: `media_player.living_room_tv`, `media_player.living_room_tv_2` (Cast) and `media_player.living_room_tv_3` (Android TV Remote), with `remote.living_room_tv`. They share one card, so the Cast title and picture show with the Android TV Remote's state. The remote entity is not named after its media player, so a small map (`remoteFor`) links `living_room_tv_3` to `remote.living_room_tv`.
- Through `remote.send_command` on it: D-pad, OK, Back, Home, Menu, and the volume keys (VOLUME_UP, VOLUME_DOWN, VOLUME_MUTE). YouTube opens with `remote.turn_on` and the YouTube activity. Power is `media_player.turn_on`/`turn_off` on `living_room_tv_3`, which still works with the TV off. Play/pause go to the entry that is playing.
- Volume goes through the room's remote keys whenever it has a live Android TV remote entity (also the Foyer and Master); other rooms keep the media player volume services.
- NostalgiaTV and Live TV stay dimmed in the Living Room: there is no ADB entry for it.
- Allowlist: `remote.send_command` accepts the three volume keys beside the D-pad keys; nothing else added.

## v2.9.114: one remote for every room

- The TV remote panel draws the Family Room remote in every room: Power left, Menu right, the D-pad with the volume pill beside it, Back and Home, the three app tiles. The horizontal volume row, the transport row and the other per-room variants are gone. What a room's TV cannot do is dimmed; `GET /api/tvs/control` returns `caps.ok` (the action names it can do, and `app:<key>` per tile) and the page dims the rest.
- A TV with no Android TV remote entity keeps every button and sends the closest thing: up and down are the volume, left and right the previous and next track (Plex: step back and forward), OK is play and pause; Back, Home, Menu and the app tiles have no equivalent and stay dimmed. A TV with one gets real keys (`remote.send_command`) and, for the app tiles, the YouTube link through that remote and `am start` through the same device's ADB entry (the same fixed commands as the Family Room).
- A device that is several Home Assistant entities (the Foyer SHIELD) sends power and volume through the entry that has the live remote, play/pause to the one that is playing, and its D-pad to that remote.
- Living Room: Home Assistant has only Cast entries for it (`media_player.living_room_tv_2`, and `living_room_tv`, unavailable); no Android TV or Android TV Remote entity exists for it, so it gets the Cast fallbacks above. A D-pad needs the Android TV Remote integration added in Home Assistant for that TV.
- Allowlist: unchanged services (no new ones); the app launch guard accepts the room's own remote or ADB entry for the three fixed app commands only.

## v2.9.113: the Foyer SHIELD is one device with the holiday projector's

- `media_player.shield` (Cast, the VLC title), `media_player.android_tv_192_168_1_220` (the ADB screen capture) and `media_player.christmas_shield` (Android TV Remote) are one physical device (Taylor confirmed it). They default to the Foyer room (they were hidden), and the Foyer card takes the Cast title with the ADB capture. Settings can still move or clear any of them. The projector's switches and automation are not touched.
- The Foyer remote uses the D-pad of any member's `remote.*` entity that is up (`remote.christmas_shield`); no new device behaviors, no app row (that stays Family Room only).
- Routes: none added.

## v2.9.112: every TV card has a picture, and never another device's

- Art order for a card that is on: the Plex session picture, the player's cover art, the library picture for an exact title (a real title only; a file name such as `SV_..._H`, `Unknown Album`, or a title equal to the app is never looked up), the same device's screen capture (shrunk to 640 px, last good frame kept on disk), the last good capture of that device (30 minutes, same app), then the app's own tile (VLC, NostalgiaTV, Live TV, YouTube, Plex; a TV icon for any other app). The tile sits under the picture on every TV card, the room page TV and the remote, so a card is never blank, also while a picture loads or fails.
- A card takes a title, picture or length only from entities of its own physical device: the same Home Assistant device id, or the fixed Family Room SHIELD group (the ADB capture, the Android TV Remote and Cast entries the remote already drives). Two devices that share a room no longer merge. This is why the Foyer TV (`media_player.shield`, Cast, VLC) no longer borrows the Family Room capture, and the Family Room keeps its own. `media_player.android_tv_192_168_1_220` is not mapped to anything.
- The text stays as the player reports it. The screen capture is flagged (`hdmi_input` on the entity) so it ranks below library art. NostalgiaTV and Live TV get app marks next to YouTube and Plex.
- Changes show within the 5 s visible-only poll: the card redraws on a new title, subtitle, app, mark, state or picture address (the address carries the picture's hash); progress follows the reported position, so a position reset moves the bar.
- Routes: none added. `/api/tvs` cards are unchanged in shape.

## v2.9.111: the TV remote without the volume slider; the source on the screen

- The full-screen TV remote has no volume slider and no dB readout. Volume is the buttons only (up, mute, down with hold-repeat); a TV without a D-pad gets them as a row on the remote. The server's `vol_set` action and the closed-loop runner (`runVolume`, the dB step learning) are removed; `vol_up` still stops at the receiver's 0 dB.
- The source badge (the Plex or app icon, or the app's name when it has no icon) is a small overlay in the top left corner of the TV screen.
- The Playing, Paused or Off chip is centered above the TV; the title and subtitle stay under it. The left column is centered vertically, a little lower than before.
- Routes: none added. `/api/tvs/control` no longer accepts `vol_set` and its caps no longer carry `db`.

## v2.9.110: a room's TV on its room page

- A room that has a TV (Settings > TV's > Room, `tvs.rooms`; a TV set to Not shown has none) now lays its room page out in two halves: the switch plate and the All Lights pill in the left half, and a large OLED of that room's TV in the right half, with its state chip (Playing, Paused or Off) under the screen. There is no stand, and the screen is vertically centered on the switch plate. The picture and title are the same as the TV's screen (`/api/tvs`, the v2.9.109 picture pipeline). Beside a TV the plate is drawn at most at 1.25 so the two fit. A room with no TV keeps the centered layout.
- Tapping the TV opens the same full-screen remote as the TV's screen (`tvremote.js`); Back returns to the room page. The TV counts as a control, so a tap on it does not leave the room.
- Refresh: `public/js/roomtv.js` (loaded when a room page opens) reads `/api/tvs` when the room opens, a few seconds after a player change (never dropped), and every 5 seconds while the room page is showing, the page is visible and no TV's screen or remote is open on top. A room with no TV does not poll. Leaving the room page stops everything. The rooms with a TV are remembered (`localStorage` `sh.tvrooms`) so the next visit lays out at once instead of jumping when the list arrives.

## v2.9.109: a TV's screen picture that always shows, and stays current

- **What the Android TV's picture is.** The Shield's `media_player.android_tv_*` (ADB) entity has no program title; its `entity_picture` is a **capture of the screen**: a 3840x2160 PNG of 2 to 8 MB. Home Assistant takes a new capture only every *screencap interval* (5 minutes by default, the Android TV integration option) and when the running app changes, and serves that one capture until then.
- **Why the card lost its picture.** `/api/media/<id>` refuses anything over 6 MB (`MAX_IMAGE`), so a busy frame (a football field, 7 MB) answered 502, the page dropped the failed image, and the card went back to its gradient; a quieter frame (1.8 MB) passed, which is why it came and went. Fixed: a capture from an ADB entity (`hdmi_input` attribute present) is shrunk to a 640 px-wide PNG (about 130 to 400 KB) by `lib/pngscale.js` (zlib only, run in a worker thread so the server never stalls), kept in memory by entity and capture key (a new capture has a new key, so an old frame is never answered for a new one), and the last good frame per TV is kept in `data/tv-frames/` (used for up to 30 minutes when HA's picture is missing or unreadable, so a reload still has a picture). Pictures of other players are unchanged.
- **Why a changed channel stayed on screen.** (1) The TV's screen asked for a new list on a player change but through a cache that answered from the previous list when it was under 8 seconds old, and then forgot the request, so a second change shortly after the first never showed. Now a change schedules one refresh (at most about 3 seconds after the last list) that is never dropped. (2) A channel change inside the IPTV app is not a Home Assistant event at all, so nothing asked again: while the TV's screen or a TV's remote is open **and the page is visible**, the list is read again every 5 seconds (nothing runs when the page is hidden or the screen is closed). (3) The picture itself can only be as new as Home Assistant's capture (see above): to see a channel change within a minute, set the Android TV integration's *Screencap interval* to 1 minute (Settings > Devices > Android TV > Configure). The 5 s polling then shows the new capture within 5 seconds of Home Assistant taking it.
- The TV's remote no longer rebuilds its buttons while a button is held or the slider is dragged, and its state events can no longer be starved by a steady stream of other events. A card whose title is only the app name ("Live TV") no longer looks the app name up in the Plex library.

## v2.9.108: TV's remote: app launch fix and the new layout

- **Apps that did not launch.** v2.9.107 started NostalgiaTV and Live TV with `remote.turn_on` on the SHIELD's Android TV Remote entity and `activity: <package>`. That integration passes `activity` on as an app *link* (an intent URI, not a package name), so a bare package was accepted by Home Assistant (HTTP 200, no error anywhere) and the SHIELD ignored it. YouTube worked because `https://www.youtube.com` is a real link: the SHIELD resolves it to its YouTube app (`cmd package resolve-activity -a android.intent.action.VIEW -d https://www.youtube.com` gives `com.google.android.youtube.tv`), so YouTube keeps that call.
- NostalgiaTV and Live TV now start through the SHIELD's ADB entity: `androidtv.adb_command` on `media_player.android_tv_192_168_1_126` with `am start -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -n <package>/.MainActivity` (`com.nostalgiatv` and `com.tiviglass.iptv`; both resolve to `.MainActivity` for the LEANBACK_LAUNCHER category with `cmd package resolve-activity --brief`). `lib/tvctl.js` allows `androidtv.adb_command` only for those two fixed command strings on that one entity; `lib/services.js` is unchanged.
- **Remote layout.** Top row: Power on the left, Menu on the right. Then the D-pad with OK, and Volume up, Mute and Volume down as a pill beside it (Harmony `VolumeUp`, `Mute`, `VolumeDown` to the Denon; the up and down buttons repeat while held). Back and Home are below the D-pad, then the app row. Play/pause, previous and next are no longer drawn on a remote that has a D-pad (the D-pad's keys do that); a TV with no D-pad (a Plex-only room) keeps its transport row. When the volume buttons are on the remote, the left side keeps the slider, the speaker mark and the dB readout and drops its own minus, plus and mute buttons; a TV without a D-pad keeps its full volume row on the left. Server actions are unchanged.

## v2.9.107: TV's remote

- Tapping a TV on the TV's screen opens that room's full-screen remote (`public/js/tvremote.js`): the TV with what is playing, a progress bar and the volume on the left, and a remote on the right (Power, a D-pad with OK, Back, Home and Menu, transport, app shortcuts). Back returns to the grid. Only the control groups the room's TV has are drawn.
- `GET /api/tvs/control?room=<key>` returns the room's controls and state (read from Home Assistant's states and the TV's card, no device call). `POST /api/tvs/control` takes `{room, action, value?}` and turns it into one fixed command (`lib/tvctl.js`). Actions: `power`, `vol_up`, `vol_down`, `vol_set`, `mute`, `up` `down` `left` `right` `ok` `back` `home` `menu`, `play_pause`, `prev`, `next`, `seek_back`, `seek_fwd`, `app`. The route is the only way to these services: `lib/services.js` is unchanged (no `remote.*`, no `volume_up`/`volume_down`). Every call is built from fixed entities and command names and checked again by `guard()`; an unknown room, action or app is a 400.
- **Family Room** (Harmony `remote.harmony_hub`, Denon `media_player.denon_avr_s760h`, SHIELD `remote.family_room_shield` and `media_player.android_tv_192_168_1_126`): Power is `remote.turn_on` with activity `SHIELD TV` or `remote.turn_off` on the hub; whether it is on comes from the SHIELD and the Denon, never the hub (the hub reports PowerOff when the SHIELD is started without it). Volume up/down/mute is `remote.send_command` on the hub to device `Denon AV Receiver` (`VolumeUp`, `VolumeDown`, `Mute`). The slider is a target: the server sends batches of Harmony steps (at most 10 presses, 0.1 s apart), waits for the Denon's own `volume_level` to move, learns how far a press goes and sends the next batch until it is within half a dB; a newer request ends the run; it never goes past 0 dB. The dB readout is the Denon's level (`level * 100 - 80`). D-pad, OK, Back, Home and Menu go straight to the SHIELD: `remote.send_command` with `DPAD_UP` `DPAD_DOWN` `DPAD_LEFT` `DPAD_RIGHT` `DPAD_CENTER` `BACK` `HOME` `MENU`. Play/pause, next and previous are the SHIELD's media_player. Apps are `remote.turn_on` on the SHIELD's remote with an `activity`: YouTube (`https://www.youtube.com`, a deep link, as Home Assistant advises), NostalgiaTV (`com.nostalgiatv`) and Live TV (`com.tiviglass.iptv`). Plex is not offered because its app is not in the SHIELD's app list.
- **Other rooms** show what their TV advertises. A Home Assistant TV uses its `media_player` features: power (`turn_on`/`turn_off`), play/pause, previous/next, volume (a slider with `volume_set` when it has it, else steps with `volume_up`/`volume_down`), mute; the D-pad (same keys) only when the TV's Android TV remote entity (`remote.<same name>`) is on. A TV playing on Plex (and not on Home Assistant) is controlled through the Plex server's player commands, as Luma does: `play`, `pause`, `stepBack` and `stepForward` sent to `/player/playback/<command>` with `X-Plex-Target-Client-Identifier` (`plex.control`); its Home Assistant TV, when there is one, still gives power, volume and mute.
- Taps show their pressed state at once; holding a direction or a volume button repeats it, one request at a time. Power, an app and play/pause are not sent twice within 400 ms.

## v2.9.106: TV's picture and name fields

- A TV card's screen is never black while its picture loads: the picture fades in over the room's own gradient, and a picture that fails to load is dropped. The pictures of TVs that are on are requested as soon as the TV's list arrives (the Home hub tile does this too), so the Home Assistant frame is ready when the card opens. The picture still covers the whole screen (`object-fit: cover`).
- The Family Room (or any room) playing a title from another app, such as a live channel's movie, shows that title's library picture on its screen (the library item with exactly that title, as Luma does); a title that is not in the library keeps the TV's own frame.
- The Home hub's TV's tile is a small OLED TV on its stand, with the first playing room's picture on its screen and "N Playing" (or "All off") on it.
- The Backyard card no longer has the string lights or the slatted floor: it looks like the other room cards.
- Settings > TV's: each row has the name field (the TV's own name as its placeholder, saved in `tvs.names`), the Room picker and the source and state. The name field now has a visible box; names saved before this update are kept.

## v2.9.105: TV's in the Home hub

- The Home hub has a third tile, **TV's**, next to Climate and Cameras. Its count line reads `N Playing` (rooms with a TV playing) or `All off`. It reads `/api/tvs` when the hub opens and again when a media player changes.
- The **TV's** screen shows one card per room that has a TV, every TV drawn as the Family Room OLED on its stand: a room scene, the screen with the picture, an on-screen title, `SxxExx · Show` (or the second line), a progress bar, a state chip and the app. Playing rooms come first, then paused, then off. It refreshes from the existing media-player and Plex movie events (no timer); the progress bars count forward on the page.
- `GET /api/tvs` builds the cards on the server from the Plex clients the owner plays on and the Home Assistant TVs (`lib/tvs.js`). A room with two TVs shows one card, filling in a title, a picture or a length from the other TV. The Plex picture is the token-free `/api/luma/img/plex` proxy and the Home Assistant picture is `/api/media/<entity>`.
- **Settings > TV's** has a Room picker per TV (`tvs.rooms`, `{tvId: roomKey | "none"}`). Defaults come from the TV's own name (Master Bedroom TV and Smart TV: Master Bedroom; SHIELD and Family Room: Family Room; Living Room; Office; Backyard), else the Home Assistant area. The two Spare Bedroom holiday Shields default to **Not shown**. Master Bedroom and Backyard are added to the picker when Settings > Rooms has no such room.

## v2.9.103: room plates are Main and Fan, with All Lights

- A room plate shows only the room's Main switch (the Settings whole-room group, labeled Main unless renamed) and a Fan switch for each fan on the plate. A room with no fan shows Main only. The Family Room carries `fan.family_room_ceiling_fan` through Settings (added to the room), although Home Assistant files it under Other.
- A 60px **All Lights** pill under the plate opens a centered popup (closes on X or an outside tap). It holds gold tiles (icon, name, bottom toggle; on is gold with a ring, off is dim) for every light on the room's plate, never the Christmas lights (the Christmas Lights room's enabled entities, or anything named for Christmas or holiday).
- Tapping a tile's icon opens the near-full-screen color picker: a large HSV wheel with a draggable teardrop pin (`hs_color` through `light.turn_on`), a DONE pill, a mode pill (color wheel, warm-to-cool white as `color_temp_kelvin`; a mode a light lacks is not offered) and a vertical brightness control with its percent (`brightness_pct`, never below 1%). A brightness-only light opens the picker with brightness only; an on/off-only light does not open it. Service calls are throttled to one per 150 ms while dragging, and the pin, mode and level start from the live Home Assistant state.
- Client only (`lib/settings.js` only changes the default Main label constant). New modules `alllights-model.js` (pure) and `alllights.js` (lazy popup code); Home and Settings are unchanged.

## v2.9.104: Settings > TVs

- A new **TVs** section in Settings lists every known TV with a name field, saved by the TV's stable id in `data/settings.json` (`tvs.names`). Plex TVs are `plex:<clientIdentifier>` (the Plex player's `machineIdentifier`): the owner's current sessions plus every TV in the owner's Plex watch history (phones, tablets and browsers are left out). Home Assistant TVs are their `media_player` entity id (device class `tv`, or a Shield, Google TV or TV by name; the Plex integration's per-user players are not listed). A TV that is playing is listed first.
- A saved name replaces the TV's own name wherever it is shown: the movie Now Playing room pill and the Video Home pill (the room in `/api/plex/now`), and a Home Assistant TV's `name` in `/api/state`. A cleared field falls back to the name the TV reports. Names are plain text, one line, up to 40 characters.
- Server: `lib/plex-lib.js` adds `tvs()` and a `tv` id on the now-playing session; `lib/app.js` applies the names and adds `catalog.tvs`; an older page that does not send `tvs` keeps the saved names.

## v2.9.102: Game Day team blocks sit wider

- On the full-screen live Game Day card, each team's logo, name, record, conference record and timeout pips sit farther out toward the screen edges, with clear space between the logo and the score. The scores and en dash stay centered, and the football icon still sits beside the team that has the ball.

## v2.9.101: Game Day live scores sit with each team

- On the full-screen live Game Day card, each team's score sits inward beside its logo, with an en dash between them (for example 0 – 7). A football icon marks the team that has the ball and is hidden when possession is unknown. Clock, quarter and network, then down and distance, then the last play, sit under the scores. The down and last-play lines hide when those fields are empty. Logos, background art, records, timeout pips, the win-probability bar, and the LIVE badge stay as they were. After the game, the scores and Final clock remain and the live-only lines go away.

## v2.9.100: Holiday Projector retriggers a stuck show

- Tapping the Holiday Projector chip (when the plug is off) and turning the Outdoor master on still call `automation.trigger` with `skip_condition: true` on "Christmas Projector - Start Show". If that automation is already running (`mode: single`), Home Assistant drops a new trigger, so SmartHome now turns the automation off and back on to cancel the stuck run, then triggers it. A disabled automation is left disabled.

## v2.9.99: no Brightness, Speed or Intensity sliders

- The Brightness, Speed and Intensity sliders are gone from the Christmas Lights Outdoor card. Indoor did not have these sliders. Switches and Controllers move up into the space. Indoor tile dimmers are unchanged.

## v2.9.98: Holiday Projector status dot, no last-run text

- The Holiday Projector chip no longer shows the automation's last triggered time. It uses the same red/green status LED as the other switch chips, green when `switch.holliday_projector` is on and red when it is off.
- A tap still starts the Christmas Projector - Start Show automation when the plug is off. When the plug is already on, a tap turns the plug off, like the other switch chips. It stays in the Outdoor master: turning the section on starts that show; turning the section off still turns the projector plug off.

## v2.9.97: Garage preset from WLED, Holiday Projector starts the show

- The Outdoor preset pill reads the Garage controller (192.168.1.103) directly. The shared live websocket already carries the current preset id (`ps`) and playlist id (`pl`); the server maps those to names from a cached `GET /presets.json` (refreshed when an id is unknown). If no preset is active (`ps` and `pl` are -1), the pill keeps the last preset picked in SmartHome, or shows the current effect name. "Select Preset" appears only when the Garage is off or its state cannot be read. A pick in SmartHome still goes through Home Assistant and shows on the pill immediately.
- The Holiday Projector button (Outdoor Switches, or an Indoor tile if it is placed there) is no longer a plug toggle. It triggers the Home Assistant automation "Christmas Projector - Start Show" (`automation.trigger`). Its chip shows the automation's last triggered time and has no red/green switch LED. It stays in the Outdoor master: turning the section on starts that show; turning the section off still turns the projector plug off. The plug's on/off still lights the master when any switch is on.

## v2.9.96: full slider knobs, live Garage preset on the pill

- Brightness, Speed, Intensity and Indoor tile sliders keep a full-circle knob at 0% and at 100%. The knob center travels between one radius and (track width minus one radius), so the scrolling card no longer clips it into a half circle.
- The Outdoor preset pill shows `select.garage_preset`'s current state whenever it is a real preset, and “Select Preset” only when that select is empty, unknown or unavailable. When the Garage Main light comes on, the server re-reads the select (read-only) so the pill updates live without a reload.

## v2.9.95: no All On chip, speed/intensity off at 0%, knob-only sliders

- The All On chip is gone from the Switches row. The Outdoor and Indoor header buttons are the master switches.
- When the Garage is off, or nothing is on, Speed and Intensity read 0% with an empty fill, the same as Brightness. This is display only; the number entities are not written.
- Brightness, Speed, Intensity, and the Indoor tile sliders only move when the knob itself is pressed and dragged horizontally. A tap or swipe on the track does nothing, and a vertical gesture scrolls the card instead of changing the value.

## v2.9.94: master Outdoor/Indoor buttons, full-width sliders, scrolling cards

- The Outdoor and Indoor icon buttons are master switches for every switch enabled in that section in Settings (Outdoor: the Switches row; Indoor: enabled indoor switches and non-controller light tiles). Newly enabled switches are included automatically. A tap turns them all off if any are on, or all on if they are off. The button glows when any of them is on. WLED controllers are never included. The separate per-button assignment lists are gone.
- Brightness, Speed and Intensity are left-aligned and run the full width of the Outdoor card, matching the Preset pill and the live LED strip.
- Each card scrolls vertically inside its rounded frame when the content overflows, so Outdoor can reach every Controller at 1280×800. The icon button scrolls with the content.
- Switch and controller chips are taller (60 px) so two-line names fit without truncation where possible.

## v2.9.93: D5 dimmer readout and large live LED packages

- Every dimmer and fan paddle uses the D5 readout: a medium blue digit core with a white glowing outline and a tight white halo, drawn directly on the white paddle, with no box. Fan words (LOW / MED / MED HI / HIGH) use the same treatment.
- The Outdoor live LED tape goes back to large 5050 packages that fill the height of the 44 px bar and run from edge to edge. Trailing unused dark LEDs in the live frame are dropped, then the active length is sampled evenly across those packages so the first and last packages map to the first and last active LEDs. Square housings stay muted gray; only the round lens glows, with a tight halo around the dot.
- Live lens colors are pushed to full value and (except near-white) full saturation, then drawn with a white-hot core, a larger saturated fill, and a stronger additive colored glow so the preview matches how bright the physical strip looks.
- Christmas Lights switches use the switch's own name (the Home Assistant friendly name). The leftover hardcoded " Power" suffix is gone, in the room and in Settings.
- The Outdoor and Indoor text headers are the glowing icon buttons (house + Outdoor, tree + Indoor), centered at the top of each card. The sliders stay where they were; the left-side slot next to them is left open.
- Those buttons toggle only the Kasa switches assigned to them in Settings (Outdoor button / Indoor button, every discovered switch, default off) — never WLED controllers. The glow follows whether any assigned switch is on.
- The Outdoor preset pill shows muted “Select Preset” when the Garage preset is empty, unknown or unavailable, or when there is no current preset.

## v2.9.92: Christmas live LED tape and slim Outdoor Preset bar

- Outdoor on Christmas Lights, top to bottom: the header, a slim Preset pill (48 px, no Preset label) that opens the same centered popup, the live LED tape, the house power control and Brightness / Speed / Intensity sliders, then Switches and Controllers. The old tall preset block at the bottom is gone.
- The live LED preview is drawn as a WS2815 tape: a dark flexible PCB with closely spaced square 5050 packages across the full width of the bar. The square housing stays a muted off-white/gray package; only the round lens fills with color, with a bright core and a colored halo that bleeds out. Unlit lenses stay dark. When the Garage is off, the tape is unlit packages.
- The Garage strip has 1157 LEDs. WLED's live feed already covers the whole strip (every 2nd LED, 578 colors, ESP32 cap 1024). The previous preview averaged those samples (and the preset's 7-LED spacing) into 160 muddy, dim dots. Downsampling now keeps the brightest LED in each bucket, the client stretches the frame across the bar, and colors are boosted so the effect reads vividly.
- Dimmer paddles in this build kept the v2.9.91 ice-blue readout (no dark window). Superseded by the D5 readout in v2.9.93.

## v2.9.91: seasonal Home wallpaper (Unsplash)

- The Home screen shows a calm landscape photo for the season: Christmas (Dec 1-26), New Year (Dec 27-Jan 2), winter, Valentine's (Feb 1-14), spring, summer, July 4 (Jul 1-4), fall, Halloween (Oct) and Thanksgiving (Nov). Dates use America/New_York. Other views keep the usual background. No key, the setting off, or any API failure means the usual background.
- Rotation: three photos a day (slots start at 12 AM, 8 AM and 4 PM ET). The server decides lazily when a client asks; the client schedules one fetch at the next slot boundary (no polling).
- API budget (Unsplash demo limit is 50/hour): one search per theme query (3) when a theme pool is older than 14 days, one `download_location` ping per displayed photo (3/day max), one `/topics` call per Test press. A hard cap of 30 calls per rolling hour is persisted in `data/wallpaper/usage.json`, and failures back off for 30 minutes. Photo bytes come from images.unsplash.com and are cached in `data/wallpaper/` (current and previous only), then served locally from `/api/wallpaper/img/<id>.jpg`.
- Key: `UNSPLASH_ACCESS_KEY` in `.env`, or saved from Settings > Wallpaper (`data/unsplash.json`, 0600, wins). The browser only ever sees a masked form (dots plus the last 4 characters).
- Settings > Wallpaper: Seasonal wallpaper on/off, Scrim strength (20-90%), and the Unsplash API Key with Save and Test.
- A scrim (vertical gradient, a soft center vignette and a flat tint) keeps the clock, temperature and date readable; a very small faint "Photo by <name> / Unsplash" sits in the bottom-right corner.

## v2.9.90: Kasa switch rows, All On, true on/off dots, controller presets, dynamic discovery

Each section of the Christmas Lights room has a Switches row above its controllers: the Kasa plugs
that power a WLED controller (and any other plug set to Outdoor), as glass toggle chips, with an All On
chip first. All On lights only when every reachable switch is on; a tap turns them all on, or all off
when they already are. Controllers holds only WLED controllers. A plug that powers a controller is named
for it ("Office Power", "Deck Power", "Deck 1", "Deck 2"); an Indoor plug stays a tile. A plug is never both.
Chips have a green dot when on, red when off, gray when unavailable.
A WLED controller with a Main light (the master for all its segments) is on or off by that light, and
brightness and the chip use it. The Main and the controller's Preset select come from the entity registry by
device (`view.main`, `view.preset` in lib/model.js), never by entity id. A controller whose Main is gone or
unavailable uses its own light. Each controller chip shows the preset it is on from its own Preset select, as a small LED line under its
name; unknown, unavailable or empty shows nothing.
Discovery is dynamic: every WLED device (its own light, `view.plat = 'wled'`) and every Kasa (tplink) switch is offered in
Settings > Christmas Lights, grouped Outdoor and Indoor with exactly the names the room shows, each with an
on/off switch and an Indoor/Outdoor choice. Items not in the built-in inventory start disabled and stay out of the room until enabled;
saved choices are keyed by entity id and never rewritten. The model rebuilds on Home Assistant's registry events, no polling.

Also in v2.9.90:
- Live LED peek: a thin glowing strip right under the Outdoor header shows what the Garage WLED is doing. The server (`lib/wled-live.js`,
  `GET /api/wled-live`) holds ONE read-only websocket to the controller's `/ws` (address from the device registry's configuration URL,
  private LAN addresses only), sends `{"lv":true}`, downsamples the binary frames to at most 160 dots and relays them as SSE. It opens when the
  first viewer connects and closes when the last leaves; the room connects only while it is open, the page is visible and the Garage is on
  (dark dots otherwise). No polling, no service calls, no device state change.
- The corner clock and outdoor temperature show on the Home screen only: no room, page (Rooms, Climate, Cameras, Video, Music), or player shows them. Room
  titles sit at the top and a room's plate is as large as the screen allows (`fitPlate` in home.js); the Christmas Lights panels are taller. Pages hide the Home
  screen's temperature and date instead of letting them show through.
- Rooms list: the room names are about 27% smaller (38 to 28 px; 28 to 20 px with four rows); card and icon sizes are unchanged.
- Climate: each thermostat's name shows again above its dial. Cause: v2.9.83 turned the Climate popup into a page and `.sheet.page .sh-head { display: none }`
  hid every page header, including the per-thermostat `.sh-head` names inside `.nz`; the Home screen's temperature and "Main Floor" then showed through the translucent page.

## v2.9.89: full indoor tile names and shorter Deck chips

Indoor tile names always have room for two centered lines, including tiles that also have a
dimmer slider, so a name like "TV Christmas Lights" is no longer cut off. Outdoor controller
chips drop a repeated device prefix ("Deck Lights Deck 1" reads "Deck 1" next to "Deck Lights").
Front Door (`light.front_door`) was already an enabled Outdoor default on the live panel; it was
only missing from the v2.9.88 mock screenshot, whose fixture used a different Front Door id.

## v2.9.88: Christmas Lights room

Rooms has a Christmas Lights card (tree icon) that opens the X3 layout instead of a wall plate. The
Outdoor glass panel has a round house button that turns every shown outdoor light and plug on or off,
thin Brightness, Speed and Intensity sliders with the blue LED readout (Brightness goes to each shown
outdoor WLED light as `brightness_pct`, never below 1; Speed and Intensity set `number.garage_speed`
and `number.garage_intensity` from 0 to 255), one chip per controller, and a Preset button. The
button opens a centered popup grid of the included presets, read live from `select.garage_preset`;
a tap sends `select.select_option` with the exact option text and an outside tap closes it. Nothing
is highlighted while Home Assistant reports the preset as unknown; after a pick, or when Home
Assistant reports a known preset, that one is lit. Home Assistant picks an option by its text, so an
option listed twice (Ravens) shows once. The Indoor panel is a grid of glowing tiles (warm for
plugs, cool for WLED) that toggle on a tap; dimmable lights also get a thin slider and LED readout.

Settings > Christmas Lights lists the candidate WLED lights and Christmas plugs with an
Indoor/Outdoor choice and a switch (defaults follow the Nov 28 inventory; the plug named Unknown
and the unavailable controllers start off), and every live Outdoor preset with a switch plus All and
None. Choices are saved in `data/settings.json` under `christmas`. Updates are the existing live
events; nothing polls. Shared list logic is `public/js/xmas-model.js`; the room is `public/js/xmas.js`.

## v2.9.87: LED readout in the paddles, a 1% light floor, and named fan speeds

Each dimmer and fan paddle shows a small ice-blue LED readout just above the status LED, in the
same size and tight halo as the L4b mockup. The number (or LOW / MED / MED HI / HIGH on a fan)
updates live while the slider is dragged, and when the device is off the last value stays as a
faint unlit ghost if Home Assistant still has it. Dragging a light all the way down sends
`brightness_pct` 1 and leaves it on; Off stays the paddle itself. Fan sliders start at the lowest
named speed, not Off, and those four names snap to the fan's real percentage steps (25 / 50 / 75 /
100 on a 12-step Kitchen or Emma fan; fewer names when the fan has fewer steps). Whole Room shows
its level too. This is on every room plate.

## v2.9.86: Rooms picker with per-room icons and a lights-on badge

The Rooms list uses a dark glass card for each room, with its own icon and accent color, a colored
left edge, and a larger centered name under a centered icon. When any of that room's shown lights are
on, the icon has a glow ring and a count badge sits at the top-right. Known rooms keep a fixed look;
a new Home Assistant area uses a mapped `area.icon` when we have a matching shape, otherwise a door
and muted steel. The grid grows from two to three to four columns so eleven rooms still fit on the
1280×800 panel. The count follows existing live state and is not polled on its own.

## v2.9.85: Home hub Cameras tile uses the first real still

The Cameras tile tries enabled cameras in Settings order, up to six, once when the hub opens, and
uses the first JPEG or PNG still. Cameras that 404 or error (placeholders) are skipped. The navy
fallback is used only when none work. Nothing is polled.

## v2.9.84: Home hub Climate and Cameras tiles

The Home hub's two tiles use the same glass language as Video Home (hairline, sheen, upright Ember label),
filled with a mode gradient and the current floor temperatures for Climate, and a still from the first
camera (or a navy fallback) for Cameras. The pair is centered in the area under the header.

## v2.9.83: rooms, Whole Room, cameras and thermostats from Home Assistant, arranged in Settings

Rooms are Home Assistant areas; Settings only arranges them. See `HA_HARDCODE_AUDIT.md` for the full list of what was hardcoded.

- The first time the server sees Home Assistant's areas it seeds `data/settings.json` (version 2) with what every room and the
  Cameras popup showed, so nothing changes on the day of the update. Kitchen's Table Light and fan (in no area in Home Assistant,
  formerly `lib/rooms.json`) become entities added to Kitchen.
- After that, a light, fan or switch added to an area in Home Assistant shows on that room's plate (on, at the end) and joins
  Whole Room if it is a light. A new area becomes a new room. A new camera shows in the Cameras popup.
- Settings → Rooms: rename a room (blank uses the area name), reorder, hide, turn paddles on or off and reorder them, add any
  light, fan or switch from elsewhere in Home Assistant, remove an added one, rename Whole Room and pick its members (lights and
  switches of the room; never fans). A plate holds up to eight switches plus Whole Room and scales to fit.
- Settings → Cameras: every camera, on/off and order. Settings → Climate: rename each thermostat pill and pin it to a climate
  entity (Automatic keeps the old name match).
- Registries are read at connect and again only on Home Assistant's registry-updated events. No polling.

## v2.9.8: Recently Released

The Media popup also shows a Recently Released movies row, above Recently Added Movies and Recently Added TV, from Luma's existing `/api/home` rail of the same name (the Plex Recently Released library). No new Luma route, and still no automations, settings, Sources, downloads or watchlist. Service worker cache `smarthome-shell-v36`.

## v2.9.7: Home screen

Home is no longer a room. A large indoor temperature sits in the center, the clock is at the top right with the outdoor temperature beside it, and the date is at the bottom center. The top-left button opens a menu: Climate, Music, Cameras, Live TV, Media, Rooms. Leave Home is gone; rooms live under Rooms. Service worker cache `smarthome-shell-v35`.

## v2.9.6: Media

A Media row in the side panel (after Live TV) opens a large popup with Luma (the luma-test instance, port 5002): a search field, then Recently Added Movies and Recently Added TV (Luma's Movies and TV Shows library rows, one card per show). Tapping a poster or a result opens Luma's expanded view: the backdrop, the clear logo (or the title), year, runtime or seasons, network, rating and genres, In Library, the Rotten Tomatoes, IMDb and Metacritic scores, the plot, and Play (Watch for a show), Seasons (episodes per season, each playable), Trailer (YouTube, in the popup), Cast and Reviews. Play is Luma's own playback on a room's TV (`/api/player/play` with the room picked here; the resume point is offered when there is one; a movie in more than one library asks which version first). None of Luma's home screen, automations, settings, Sources, downloads or watchlist is here.

The server builds each route at `/api/luma/*` (`lib/luma.js`) from a fixed set of Luma reads: `home`, `search`, `movie/<rk>`, `show/<rk>`, `show/<rk>/season/<n>`, `reviews`, `rooms` (ids and names only; no hosts, ports or passwords), `resume/<rk>`, `img/plex` and `img/tmdb` (Luma's image proxies, strict paths), and POST `play` (a configured room id; the address is never taken from the browser). Luma's service key (`LUMA_API_KEY`, its companion-app auth) stays on the server; nothing else is reachable. `LUMA_URL` overrides the upstream (default `http://192.168.1.62:5002`). Without a key the routes answer 503. The CSP gains `frame-src https://www.youtube-nocookie.com` for the trailer.

## v2.9.5: Live TV

A Live TV row in the side panel (after Security) opens a large popup with the Live TV app (`tv-guide`, port 5095): Home (featured, Favorites, Sports, News, Movies, then the group's channels), Guide (a 6-hour grid), search, a channel's detail, Watch (plays in the popup, hls.js from `public/js/vendor/hls.min.js`) and Watch on TV (the Live TV app's room API, which hands off to Game Day over ADB). Favorites are kept on this panel (`localStorage sh.tv.favs`).

v2.9.267: Watch on TV's Where do you want to watch? picker lists **This Device** first (plays the channel here, like Watch), so it opens even with one room or none. On mobile, Watch on TV under a playing channel now opens the same Luma Select Room sheet (with This Device) as Watch, instead of the Live TV app's own room list.

v2.9.268: the always-on wake word no longer stops for good when the mic is busy at start ("Could not start audio source", e.g. while the old page lets go of it after a reload): it releases the mic and retries with the usual backoff, and shows the error only after five tries. A tablet browser (iPad, Fire / Silk, Android without "Mobile") that opens `/mobile` is sent to `/` (the tablet app); `/mobile?phone` keeps the phone layout.

v2.9.269: six fixes in the phone app, which read fields this server doesn't send: **Sources** lists the releases again (and Grab sends the list and release ids; a failed tracker search says so), **Resume** is offered (after the room is picked: Resume from the saved spot or Play from beginning; movies, episodes and shows), **Trailer** shows (the Plex trailer through the server for a library title, else YouTube), the **Movie Wheel** deals movies, **download progress** is a real percentage, and **episode descriptions** show. `test/mobile-luma.test.js` runs the page against the real routes with only Plex and Luma faked. The tablet app is unchanged.

v2.9.270: getting media from the phone app (`public/js/mobile/get-media.js`; needs Luma with `/api/settings/tv/add-options`). **Sources** asks step by step: the season (any TMDb lists, owned or not), full season or one episode, resolution, type; then the releases, the recommended one first and open, sorted by seeders or newest, with the trackers that weren't searched named (`/sources?type=tv&episodes=1` adds single episodes with their `ep` and drops other shows whose release only mentions this title; the tablet's answer is unchanged). **Add to Watchlist** on a show that isn't in the library adds it to Luma's TV: what to get or chosen seasons, quality, library when there are several (`/tvoptions`, `/tvseasons/<tmdb>`, `/tvadd` takes `seasons`, `profile`, `library`). **Upgrade** on an owned movie, and Add to Watchlist on any other, pick a Luma quality profile (`/watchlist/profiles`, POST `/watchlist` takes `profile`).

v2.9.271: three phone pages (`public/js/mobile/luma-pages.js`). **Downloads & Activity**: a row opens its title, its arrow shows the file, tracker and size; what is downloading refreshes every 5 s while the page is on screen, and says so when qBittorrent isn't answering (`/activity?detail=1`). **TV Calendar** (the Home pill opened the Watchlist): a week, a day at a time, by air time, each episode in the library, downloading, missing or still to come (`/tvcalendar?week=YYYY-MM-DD`). **Libraries** (the Home pill opened Movies): every Plex library, sorted, by genre, with an A to Z strip. The tablet's answers are unchanged.

v2.9.272: cancel a download from the phone's Activity (`POST /api/luma/cancel`, Luma's `/api/downloads/cancel/<hash>`): its arrow, Cancel Download, then a confirmation. Luma refuses one that has finished; removing those stays in Luma, for the owner signed in there.

v2.9.273: three phone features (`public/js/mobile/discover.js`). **Reviews** on every movie and show, a tap for the full text. **People**: a People filter in Search, and a page for anyone (from Search or a title's cast) with their bio and titles by acting, directing, crew or as themselves, marked when in the library (`/people?q=`, `/person/<tmdb id>`, `/person?name=&kind=&tmdb=`). **Movie Wheel filters**: library, genre, decade, actor, rating and unwatched. The tablet is unchanged.

v2.9.274: phone (`public/js/mobile/title-tools.js`). Hold a card on Home: a missing movie can be hidden for good, a Coming Soon one taken off the watchlist. **File Info**: on a movie, each library under Available In opens that copy's file, size and tracks (`/fileinfo/<rk>`). **Fix Match** (from File Info, and on every show in the library): search Plex, pick the right title, confirm (`/match/<rk>?title=`, `POST /match` with one of the matches offered); Luma makes the change in Plex. Undoing a dismissal and unmatching stay in Luma. Also fixed: Media's back button changed the address to Home but left Media on screen.

v2.9.275: phone. **Now Playing** (Menu, and Home's Rooms pill): what each of Luma's rooms is playing, then friends and family streaming from this Plex server (`/playing`, Luma's `/api/plex/sessions/active`). **Notifications** (`public/js/mobile/push.js`, `public/sw.js`): Luma still sends them; the phone signs up under Menu, Notifications, and a tap opens the title in SmartHome. Needs the https address, and on an iPhone the app on the Home Screen. `POST /push/subscribe|unsubscribe|test`, `GET /push/key`.

v2.9.276: phone. Home's four buttons (Live TV, Sports, Home, Cameras) stay on screen with the top bar while the rails scroll. The Sources sheet has a centered heading, no close button (pull it down or tap outside) and no title name, and says when a tracker reached its search limit instead of only "Not searched" (`resting` beside `down` in the Sources answer).

v2.9.277: phone. Cameras opens a page to pick Security or 3D Printer. 3D Printer is the whole P1S app: live camera with full-screen zoom (stills when the stream fails), the print with its plate picture, Pause/Resume/Stop, temperatures, speed, light, AMS and filament, and its notifications (`printer-push.js`, a worker of their own as the P1S monitor signs them with its own key). Security: cameras without stills (Nest) play live in their tile, full screen is live video with zoom, and locks and the alarm work (a second tap, or a code). New `/api/p1s/name`, `/api/p1s/push/key|status|subscribe|unsubscribe`.

v2.9.278: phone. Every page is a sheet over Home (a page opened from a page is a sheet over that one), with a notch and its title centered under it, and no X or back button: pull it down, tap the notch or tap above it. The page underneath is where you left it, and the phone's own Back does the same. Search, Live TV and its channel and player sheets, title pages and the full-screen camera follow. Home looks for new rows when a sheet over it closes.

v2.9.279: phone. Sports is the whole of Game Day in a sheet (`/gd/?sh=phone`): live scores with field position, Must Watch, My Teams, rankings and standings, game pages, team schedules, search, settings, its player and Play on TV, for the NFL, college football and college basketball. It replaces a short list whose phone player used an address that never existed. Needs Game Day's page with basketball. `/gd/` without `sh=phone` is unchanged.

v2.9.280: phone. A new Home (`public/js/mobile/home.js`): a greeting by the time of day (tap it for the menu), the weather over the Weather screen's own sky picture with both floors' temperatures, tiles for Lights, Climate, TVs and Sports, the front door and driveway cameras, the rooms, what is playing (Spotify and each TV, with pause; what was being watched last when nothing is), and a bar at the bottom with the Jarvis orb in its middle. It stays mounted and redraws only the parts that read differently; it asks for nothing while covered or asleep. Luma's rows (Continue Watching, new arrivals, Coming Soon) and their shortcuts moved to Media's Overview (`rails.js`). The whole phone app, Live TV and Sports included, has new colours: near-black navy, slate cards, soft blue, green for on, amber for lights and heat. Music on the phone now reads and sends what the server uses; its library and search were empty and its buttons were refused.

v2.9.281: phone. Home goes from the weather straight to the cameras: the four tiles, the bell and the arrow are gone (the greeting still opens the menu, which has Notifications). Every camera shown in Settings is in a row that scrolls sideways; only those on screen load. The weather card has the Weather page's line, such as "Rain expected around 12 AM".

v2.9.282: phone. Home is drawn as the house is right now. The real sky runs to the edges of the screen, and over it one sentence says how things are: someone a camera sees at a door, the temperature outside and what the Weather page says, the temperature inside, and where lights are on. Each bright phrase opens what it names. Under it: **Turn off N lights** (a second tap confirms; it turns off the lights the rooms on Home count, not every light in Home Assistant) and **Leaving home** (the keypad). What is playing is one wide card, only while something plays. Every room is a window with its own picture, lit when its lights are on and as bright as they are; a room with no lights-off picture gets a moonlit one. The lamp button switches a room; press a room and slide to dim it (sent once, when the finger lifts). A room with no picture and no lights is only on the Rooms page. Then every camera, Up next (the 3D print, calendar events today and tomorrow, the next game within a week), and Live TV, Movies, Shows, Music and Sports with what was being watched last. The bar has Menu where Rooms was; Rooms and Climate are in the Menu.

v2.9.283: phone. Home again, simpler: no room pictures, no sentence, and black instead of navy, with every tile in the colour of what it shows. Weather (the temperature, the condition and the Weather page's line, on the colour of the sky) beside the thermostats (each floor now and what it is set to; ember while heating, blue while cooling). What is playing keeps its card; when nothing is, it is what was being watched last. **Up next** is tiles: the 3D print (its plate picture in a progress ring, percent, when it is done, the layer), the next game in both teams' colours (the score while it is live), and calendar events today and tomorrow. Then every camera. When a camera sees a person, a yellow line at the top opens it. The bar is Home, Rooms, the orb, Cameras and Media again; the menu is a button at the top right. Pages opened from Home keep their colours.

v2.9.284: phone. Home in quiet charcoal with more room everywhere: the weather in one row, a tile for each floor that is tinted only while it heats (warm) or cools (blue), and what is playing. **Recent Activity** replaces Up next: what is going on now (a person at a camera, the 3D print, a live game, a vacuum cleaning, downloads), what is coming (calendar events today and tomorrow, a game within four days), then the last four things from the past two days (movies and episodes added, a failed download, a person seen in the past day). See all opens Downloads & Activity. The bar is taller, with a pill behind the current tab, and the menu button is larger. New `GET /api/sightings`: when each `binary_sensor.*_person` last went from off to on, kept in memory while the server runs.

v2.9.285: phone. Home is darker, and its top is only the date, centered; a tap on it opens the menu (the greeting and the menu button are gone). The floors' tiles are centered. Recent Activity: each download has its own row with a progress bar, percent, time left and speed (three at most, then how many more), looked at every 8 seconds while something downloads; of what arrived, only the newest movie from Newly Released and the last three episodes from the past week; a download that failed in the past day.

v2.9.286: phone. Home is a darker navy. The date stays at the top while the page scrolls. In Recent Activity the newest released movie comes before the last two episodes. The orb is on Home only, not over pages and sheets.

v2.9.287: phone. Home has a search bar for movies and shows (Luma's search, the same sheet as Media's) under the thermostats. The weather card has the temperature on the left, the place, and the picture on the right; the floors' tiles have no icons; Recent Activity has no See all (Downloads & Activity is in the Menu). The Weather page shows the place too; it never did.

v2.9.288: phone. Home's weather card is the temperature, the place in the middle and the picture, over a soft view of the sky outside (the Weather screen's, or the one chosen in Settings); the condition and the forecast line are on the Weather page. Home has no search bar; Search is on Media.

v2.9.289: phone. Home's weather card is centered: the place, a larger temperature, and the condition under it; no picture.

v2.9.290: phone. Home's top is the heading Home, like the one of Activity (Recent Activity before); a tap on it opens the menu, and it scrolls with the page. The date and the place on the weather card are gone. The 3D printer and each download have a card like what is playing, only while they run, and the cameras come right after them, without a heading.

v2.9.291: phone. Home has larger headings, and a search button at the top right (Luma's search). The weather card has the place again and a large picture on the left. Activity became Latest Media (the newest movie, the last two episodes, a failed download) and Upcoming Games: the next football game of each team followed and Maryland's next three men's basketball games (GET /api/games/upcoming; ESPN). A person at a camera, the vacuum and the calendar are in a card under the cameras while there is any; when a camera last saw a person is on its picture. The printer's card is titled Printing, without the layer.

v2.9.292: phone. Home's search is on Home itself: the button turns the heading into the field with the keyboard up, and the results take the place of the cards until it is closed. The card of what is playing has no pause button and shows the whole name; an episode from Plex reads as the show, then S1 E2 and the episode's name (it was the other way round, on the TVs pages and the tablet too). Upcoming Games has one game for each team.

v2.9.293: phone. Home's cards (playing, printing, downloading) have a smaller title on one line. On the weather card the condition is under the picture, the temperature is in the middle of the card and the place at its top.

v2.9.294: phone. Home's weather card reads down the left: the place, a larger temperature, the condition; a large picture is on the right.

v2.9.295: phone. On Home's weather card the condition is centered under the temperature, and the left side sits a little further in.

v2.9.296: phone. Home's cards have a new look, from a picture of how it should be: the TV with the app at the right, a still beside the name, the episode with the minutes remaining, a small pause button, and a bar the width of the card. The printer and the downloads have the same card, with the percent at the right.

v2.9.297: phone. 3D Printer has a new look, from a picture of how it should be. Under the video: the job with the time elapsed and remaining, a picture of the P1S and its AMS with a line from each part to what it is doing (hotend, filament, heatbed, and the chamber fan, since a P1S has no chamber thermometer), the AMS's humidity and spools, and tiles for the settings. Speed, the heatbed's target (0-100 °C) and the three fans can be set (`POST /api/p1s/command` with `speed`, `bed_temp` or `fan` and a whole-number `value`; 409 when the printer refuses). These, the elapsed time and the humidity need the P1S monitor's bridge of Dec 28, 2026.

v2.9.298: phone. TV Remote is only a remote: no Smart Home header, chips, TV chips or now-playing card, and a long black remote after the SHIELD TV's that fills the page. Its keys have marks and no words. The TV's name is at the foot of the remote; a tap there picks another TV. What a TV can't do is dimmed, also for a TV that can do nothing now, and a refused tap says so.

v2.9.299: phone. TV Remote has the TV's name at its top, between Power and Menu (a tap picks another TV), and over the dial a screen with what is playing: its picture, title and time. A TV picked after opening the remote from Home's card stays picked.

v2.9.300: phone. TV Remote without the YouTube, NostalgiaTV and Live TV keys, with a smaller dial, and with Volume up over Volume down at the right.

v2.9.301: phone. Rooms and one room look like the Hue app: a card a room in the color of its lights, with a switch and a slider, and in a room a tile a light (a tap opens its brightness and color). A room's main switch and slider move only the lights on its Main; Settings, Rooms has a switch for each light to put it on Main or take it off (off Main it is in the room's Devices, with its own switch, on the tablet too), and so does the ••• in a room on the phone. Climate and Rooms have their own names at the top and no chips. The remote's dial is its earlier size.

v2.9.302: phone. A room lists all its lights together, WLED ones on its photo included, and the rest by kind (Switches, A/V, Fans, Vacuums and so on). A tap on a light opens a color disc (color, or warm to cool white), its brightness and the room's lights along the bottom: tap more of them to set them together. Lit cards are the Hue app's yellow, or the light's own color.

v2.9.303: phone. The color disc shows every light that is on. Lights with the same color share a pin with their number: drag it to move them all, tap it for a pin per light, drop one pin on another to join them. No name at the top of it.

v2.9.305: phone. A tap on a numbered pin opens a ring in the middle of the disc with a button per light: pull one out to give it its own color, tap one to pick it, or tap elsewhere to close it. A room's lights are one row that scrolls sideways, three and a half in view.

v2.9.306: phone. On the color disc a pin stays where it is put while its bulb catches up, the others keep still, and a Hue room opens as its lights instead of being a pin of its own.

v2.9.307: Settings, Cameras is a list you add to: any camera entity in Home Assistant, also a hidden one, with its order and a remove button. The phone's Home follows that order. A camera new to Home Assistant shows once it is added.

v2.9.308: phone. A room, and everything opened from it, is a full screen with a back arrow, and its color goes up behind the clock; the list of Rooms stays a sheet. A light opens like in the Hue app: the disc comes down and the row of lights glides to the bottom. It opens on its own, a tap on another picks that one, and lights that share its color are a dot under its pin (a tap there picks them all).

v2.9.309: phone. The strip behind the clock has the color of the room or light page under it. iOS 26 and later paint that strip themselves, from the background-color of a fixed element at the top (`syncCap` in `public/js/mobile/app.js`); a page can no longer draw there, and `black-translucent` is gone. Each launch logs the phone's window and screen size (`docker logs smarthome | grep '\[voice\] screen'`). The light boxes are wider and shorter, without the percentage.

v2.9.310: phone. The bar iOS paints over the clock area took its color from `body`, which stayed Home's: `body` now has the color of the page on top too. The page also asks for that area by name (`viewport-fit-top=cover`, new in WebKit in November 2026), and a room's color is even as far down as the bar goes.

v2.9.311: phone. A room's color fades evenly from under the clock to the foot of its header, and the clock area dims with the room (iOS's bar there can only be one flat color).

v2.9.313: swiping a sheet down works the same everywhere (`public/js/swipe.js`; it replaced a separate copy in each kind of sheet). A quick flick closes it however short, a slow pull closes it past a quarter of its height (110 px at most), it can be caught while it is still sliding, the room picker can be pulled by its rows, and a live update under the finger no longer loses the swipe. `test/mobile-swipe.test.js` uses real touches.

v2.9.312: the wall tablet's Voice Assistant switches (Settings, Voice) are saved on the server as `voice.tablet`, and can be changed from any browser. They lived in the tablet's own browser storage, and when Fully lost that on Dec 28 the Jarvis button went away. Phones and computers still keep their own.

v2.9.314: phone. Home has a Continue Watching row that scrolls sideways: every movie and show in progress, last watched first, read from Plex's On Deck (`/api/luma/continue`). It used to be one card, shown only while no TV and no music was playing anywhere. A title that is on a TV now is left out, as its card is above. A tap opens the room picker, and a room plays from the saved spot without asking. The TV remote has a button beside the search on Home.

v2.9.315: phone. Every room has an A/V section with its TV, which opens the remote. A + there adds a TV: the steps of Luma's own Add room (Android TV, Roku or Kodi, then how it turns on), through `lib/tv-setup.js` to Luma's `/api/rooms`. Luma lets SmartHome's key set up a new room and nothing else (Luma's `SETUP_S`). It only works from home: the phone is on the public address even there, so `lib/house.js` compares its internet address with the house's.

v2.9.316: phone. Everything going on now is together on Home, between what is playing and Continue Watching: a game, the 3D printer, downloads, and the vacuum from when it leaves its dock until it is back. A game of a followed team leaves Upcoming Games when it starts and becomes Game Day's scoreboard card (`public/js/mobile/game-card.js`): score, clock, down, ball, timeouts and the field. `/api/games/upcoming` carries Game Day's word on it as `live` (asked only around a game), and Home looks every 15 seconds. A tap opens that game in the Sports sheet (`/gd/?sh=phone#game=nfl:<id>`); closing it goes back to Home.

v2.9.317: tablet and phone. A camera's large view has sound, and a Reolink camera that turns has arrows, a home button and zoom (`public/js/camctl.js`, `public/css/camctl.css`). Sound is off until its button is tapped; each device remembers that. Tiles are always silent. A Reolink with its Record audio switch off in Home Assistant sends silence, and its sound button says the microphone is off (`soundOff` in `/api/camera/<id>/info`). Arrows turn the camera while held: `POST /api/camera/<id>/ptz` with `{action:'move', dir}`, repeated every second, then `{action:'stop'}`; `lib/ptz.js` stops a camera it has not heard about for 2.5 seconds, and when the server shuts down. The buttons are found by device in the registry. The TrackMix turns at speed 20 of 64; the E1 Pro has no speed setting. Zoom only shows on the TrackMix's second lens, so the picture changes to the telephoto camera above 1x and back at 1x.

v2.9.324: phone, tablet, Settings. **Notify Me** on a game still to come (Sports) and a program still to come (Live TV). This server sends each one itself (`lib/reminders.js`, `lib/webpush.js`; `data/reminders.json` holds its push key, the phones and the reminders), not through Luma. Settings > Notifications: how long before, for Sports and for Live TV. A phone's reminders go to that phone; the wall tablet's go to every phone with Reminders on (phone app > Notifications, which also lists and removes them). Games are looked up again every 5 minutes, so a moved kickoff moves its reminder. `GET /api/reminders`, `POST /api/reminders/{add,remove,device,test}`. Also: a phone that lost its sign-up for Luma's notifications signs up again when the app is opened; before, it only renewed one that was still there.

v2.9.323: Settings > Christmas Lights. One switch for all of them (`POST /api/christmas {on}`). Off turns every enabled light and plug off, takes them out of the rooms and hides the Christmas Lights page; on puts each in its room and turns it on. Lights switched off in the list are left alone.

v2.9.322: Settings. A sensor in the entity picker has Home Assistant's whole name (the room's name was cut off its front: "Family Room Temp" read "Temp"), and a device that is unavailable says Offline.

v2.9.321: phone. The link is above "Continue ... in", so that line leads into the rooms.

v2.9.320: phone. That link says Go to Show or Go to Movie, and is larger.

v2.9.319: phone. Live TV, Sports and Music on Home are Luma's narrow pills, and a Continue Watching title's page is a small link under its name, over the rooms.

v2.9.318: phone. Continue Watching on Home lists what Plex lists: a title that is on a TV now is no longer left out. A tap asks for the title's page or the room to go on in. Live TV, Sports and Music are buttons above it, and the row of buttons and the name are gone from the top of Media, which keeps a larger search button (Movies and TV Shows are under Libraries). The picture on the TV remote opens what is playing when it is in the library: `/api/tvs/control` carries it as `card.media` (`show:<id>` or `movie:<id>`).

The server proxies an allowlist of the Live TV app's routes at `/api/tv/*` (`lib/livetv.js`): JSON (`groups`, `now`, `guide`, `search`, `home`, `program/<n>`, `alts/<id>`, `play/<id>`, `rooms`, POST `prewarm/<id>`, `keep/<id>`, `rooms/<room>/watch`) and media (`stream/<id>/index.m3u8|seg_N.ts`, `logo/<id>`, `art/...`). The Live TV app treats LAN requests as its owner, so this app's own PIN gate protects the proxy; no cookies or forwarded headers go upstream. `LIVE_TV_URL` overrides the upstream (default `http://192.168.1.62:5095`). The CSP gains `media-src 'self' blob:` for hls.js.

## v2.9.0: the new Home screen

Home shows one thing: the room's light switch plate. Top left is the side-panel button; top right the date, weather and clock; the room name sits centered above a smoky-glass plate of Decora paddles (1 to 4 gangs, sized to fit) with a label under each; the first-floor temperature (`climate.main_floor` `current_temperature`, number only) is at bottom left and a blue, icon-only Leave Home button at bottom right. The old pills, camera strip, scene shelf, room tiles and Echo card are gone from Home.

- **Paddles**: a tap anywhere on a paddle toggles it. Turning on always goes to full, never the last level: a light gets `light.turn_on` with `brightness_pct: 100` and a fan goes to High (`fan.set_percentage` 100, or its last preset; a light or fan that cannot dim or step just turns on). Turning off is `turn_off`. The slider is how to set a lower level. The LED is green when on and dim blue when off; an unavailable device has no LED and a faded paddle. A thin slider beside each paddle dims a light (`brightness_pct`, throttled to 150 ms) or sets a fan to Off, Low, Med or High (`set_percentage`, or `set_preset_mode` for a fan that only has presets). Dragging up from zero turns the device on and dragging to zero turns it off (a pending dim is cancelled so it can never turn the device back on). A press and hold on a paddle opens the existing light or fan popup. Calls go through the same `POST /api/service` route as before; the Home Assistant token stays on the server.
- **Names**: a paddle's label is the entity's live `friendly_name` from Home Assistant, and the room name is its Home Assistant area name. When the entity name starts with the room name as a whole word ("Kitchen Island Lights" on the Kitchen panel) that leading word is dropped; any other name is shown exactly. A rename in Home Assistant shows on the plate live.
- **Room**: `?room=<key>` first, then the choice saved on this panel (hold a room in the side panel for half a second), then `HOME_ROOM`, then Kitchen. A key that matches nothing falls through to the next one.
- **`lib/rooms.json`** lists the rooms and their switches by hand (`entity`, `dimmer` for lights, `speeds` for fans, and an optional `scene`; `label` and a room `name` are optional overrides and are set only when you want to replace what Home Assistant says); it is how the Table Light, which has no Home Assistant area, lands in the Kitchen. Rooms with a light or fan in Home Assistant that are not listed there still appear in the side panel's Rooms list.
- **Leave Home** calls `scene.leave_home` only when that scene exists. No such scene exists in Home Assistant today and none is created, so the button is a placeholder that does nothing until it does.
- **Side panel** (top-left button; tap outside or Escape closes it): Climate, Lights, Music, Cameras and Security rows, each opening the popup it always opened, then the Rooms list. The Climate row shows both floors; tapping a number opens that floor's popup. Cameras is now a popup (a 2x2 grid of live tiles); a tile opens the large view and closing it returns to the popup. Camera streams run only while the Cameras popup or a large view is open.
- **Thermostat** (`climate.main_floor` and `climate.upstairs`): one Climate popup with both floors side by side, Main Floor on the left and Second Floor on the right, each its own Nest with its name above it, its own ring, its own setpoint timer and its own mode menu. It opens from the side panel's Climate row (either floor's number) and from the temperature at the bottom left of Home; a tap outside closes it. The names are the explicit labels in `CLIMATE_PILLS` ('Main Floor', 'Second Floor'), not HA's friendly names (`climate.upstairs` is named Upstairs in HA); the entities are found the same way the side panel finds them. The dials are 540 design px each at 1280x800 and scale down with the viewport (405 px at 960x600). Each dial is a Nest: a metal ring around a black glass face. Turn the ring (12 degrees is one detent, one step of `target_temp_step`, held at `min_temp` and `max_temp`) and the setpoint follows the finger; the orange (heating) or blue (cooling) arc runs from the current temperature to the setpoint. Nothing is sent while the finger is down. The setpoint goes out as one `climate.set_temperature` 800 ms after it lifts (a new touch cancels the wait, and closing the popup sends it at once). When Home Assistant refuses it, or its state does not match within the overlay window, the dial goes back to what Home Assistant has and shakes. Tapping the face opens the in-face menu (closes on a tap, or after 6 seconds): Heat, Cool, Heat·Cool and Off from the entity's own `hvac_modes`, plus **Eco** and **Fan** only when Home Assistant returns `preset_modes` with `eco` and `fan_modes` (`climateView()` now passes `preset_modes`, `fan_modes` and `fan_mode` through). Heat·Cool shows two setpoints (`target_temp_low` and `target_temp_high`, kept 3 degrees apart); the ring moves whichever end the touch started nearer to. Off shows Off and a still ring; an unavailable thermostat shows a dash. Each dial has a round grab knob on its track at the setpoint (one per setpoint in Heat·Cool, none while Off or unavailable). It moves with the setpoint, grows about 25% while it is dragged, and its touch target is at least 56 px (84 design px, never under 56 CSS px); dragging the knob follows the finger along the track, while the ring still turns in detents. A tap anywhere outside the dial closes the popup. The glow is stacked strokes in the face SVG and the ring is a conic gradient turned with a transform, so there is no `filter` and no live blur. `climate.set_preset_mode` and `climate.set_fan_mode` were added to the service allowlist (`lib/services.js`, one short string each); the mock handles both. The popup code is `public/js/nest.js` (UI) and `public/js/dial.js` (the numbers, tested in Node).
- **v2.9.2, paddles and sliders**: every paddle is white whatever its state; only the LED shows it (green on, red off, gray when unavailable, which is also non-interactive). A slider drag moves the knob and fill by transform alone, once per animation frame; it re-renders nothing and touches no app state while the finger is down, sends at most one call per 300 ms (never zero mid-drag, a fan only when its step changes) plus one exact call on release, and ignores state echoes for that device until the call has settled plus 1.5 s, after which the real state wins. `pointercancel` and `lostpointercapture` end the drag the same way as a release.
- **v2.9.3, white-plate dimmers**: each switch is a Lutron-style dimmer on a matte white plate: off-white sub-frame, white paddle with the green/red/gray LED at its foot, and a recessed slot on the right edge with a white 10 x 28 tab. The blue glow sits in the slot directly above the tab and fades upward; there is no fill below it and no glow when the light is off. A fan tab snaps to Off, Low, Medium and High. The slider touch area is at least 64 x 218 at 1280x800 (reaching up from the bottom of the slot), though the slot is thin. Only the foot of the paddle toggles (at least 70 px tall, full paddle width, around the LED, behind a dead band below the slider); a tap there must be quick and nearly still, taps shortly after a slider touch are ignored, and a drag never toggles. Toggling on still goes to 100% or High. The v2.9.2 fast drag is unchanged.
- **v2.9.4, slot fill**: the blue in each slot is now a fill that follows the tab, replacing the glow above it: blue from the bottom of the slot up to the tab, dark above, empty at off or zero, unclipped at 100%. It is scaled with `scaleY` from its bottom edge in the same animation frame as the tab (no transition while dragging, no re-render). Fan steps work the same way, ending at the snapped tab. Nothing else changed.
- **v2.9.1, bigger plate**: the 3-gang plate is 1.35x larger (paddles 1.35x taller and wider, sliders and knobs scaled to match, knob round and at least 56 px) so it fills over half the screen height at 1280x800; it stays centered, clear of the room name, clock, menu button, temperature and Leave Home. A 4-gang plate steps down to 1.15x so it still fits; 1 and 2 gangs use the large size.
- **v2.9.1, thermostat color**: Heat is orange `#FF7A1A` and Cool is blue `#2E9BFF` on the dial arc, halo, rim light and status label even when idle. Idle shows the same color at 45% with the mode as the label (Heat, Cool, Heat·Cool); full brightness while `hvac_action` is heating or cooling, or when the new setpoint calls for it. Heat·Cool is orange at the heat end and blue at the cool end. Off and Unavailable stay gray.
- **Slider knobs**: each paddle's side slider has a clear round knob (44 design px, wider than the track) with a touch target of at least 56 px (80 design px, never under 56 CSS px), and the knob grows a little while it is dragged.
- **Fast on the Fire HD 10**: no `backdrop-filter`, `filter` or `will-change` anywhere; the glass is the pre-blurred wallpaper and static gradients. All Home lengths scale from the viewport (`--u`, 1 px at 1280x800).

## v2.8: Home screen, Lights and Security popups, panel sizes, Echo Show Now Playing

- Header pills, in this order: Main Floor, Second Floor, Lights, Music, Security. The Kitchen, Fans, Speakers & TVs and room pills are gone; the whole-home audio pill reads Music. Climate pills stay temperature-only.
- Lights pill: opens the light popup (toggle under the slider, color balls) for a whole-house light group. The group is `LIGHTS_GROUP_ENTITY` when set and present, else a `light.*` entity whose `entity_id` attribute lists several lights and whose name says all, house, home or whole, else the Kitchen virtual group. Room groups are never picked automatically. Calls go to `POST /api/lights` (replaces `POST /api/kitchen`).
- Security pill: a popup with the two clear cameras (`front_door_clear`, `driveway_clear`) plus every `lock.*` (Lock and Unlock) and `alarm_control_panel.*` (Arm and Disarm). A tap asks for a confirming second tap; an alarm that needs a code shows a keypad, and the code goes only to Home Assistant (`POST /api/security`), never stored or logged. With no locks or alarms it shows the cameras alone.
- Scene shelf: Arrive Home, Wake Up and Leave Home are large pills centered at the bottom of Home. They are placeholders until matching Home Assistant scenes exist; nothing is created.
- Size pass for a wall panel: touch targets of 56 to 64 px or more, larger type and icons, Home does not scroll at 1280x800 (the camera strip gives up height when the mini player is docked). Phones keep the compact sizes.
- Now Playing is the Echo Show layout: square album art left, large title and artist, Spotify mark, a full-width progress bar with elapsed/total time and seek, one centered row of round buttons (shuffle, previous, play/pause, next, repeat), and a room pill at the bottom left that opens the room picker with a volume slider on each row (Family Room drives the Denon and is disabled while it is off). The background is a dark blur of the album art, drawn once per album. The volume slider is no longer on the full-screen view; the mini player keeps its own. `POST /api/audio` gains `seek`, `shuffle` and `repeat` actions.

## v2.8.1: Now Playing without a mini player, search detail pages, context fix, tile names, Fire camera swap

- No docked mini player on Home. While music plays, the full-screen Now Playing is up; a tap outside it or the close control dismisses it, and after 60 seconds with no pointer or key event while music still plays it returns (never over a popup, a sheet or the PIN gate). Paused or stopped: Home only. The Music header pill opens the Music popup as before.
- Room picker volume sliders are a thin line with a round ball, no fill.
- Search: an album, playlist, artist or show opens its detail page (`/api/spotify/detail`, now also for artists' top tracks and albums and for shows' episodes); a track keeps the current play behavior. Play To opens from the detail page's Play button.
- Now Playing's album line and art tap follow the playback context (`context.uri`), falling back to the track's own album only with no context. The context the app started is remembered as a fallback and cleared when the track leaves it. `GET /api/spotify/now` adds `context`.
- Home header pills: fill `rgba(255,255,255,.12)` (day: a darker rgba, no `brightness()`), `backdrop-filter: blur(20px) saturate(1.3)` on the five pills only, 20px labels, 16.5px values, a faint text shadow.
- Tiles show the live Home Assistant name (area prefix already stripped by the model); the design names in `layout.js` are only a fallback.
- Home's camera slots use `camera.front_door_fluent` and `camera.driveway_fluent`.

## v2.8.5: a stale Spotify state no longer sends the wake, Now Playing needs a live position

- The Spotify entity's feature bits no longer gate a start: only its `source_list` does, and any state but unavailable/unknown counts. When the room is not in the tracked list, the start asks Home Assistant to update the entity (`homeassistant.update_entity`), reads it over REST (`GET /api/states/<id>`, kept as the tracked state) and looks again before anything is said to Alexa. The `play Spotify` wake therefore never fires when the entity lists the room's source.
- The start logs `step=spotify_state` (and `step=spotify_refresh`): state, feature bits, whether select and play_media are set, `source_list` length, current source and the chosen source.
- Waiting after the wake also refreshes the entity about every 1.5 s. If an Echo plays anything after the wake it is taken as the session: the entity is read once more, the room's source is selected when listed, and the exact item is played at once (`step=echo_session`) instead of waiting for the device and stopping. Only an item that never plays is stopped.
- Now Playing believes an Echo's `playing` only while its position is live: written within the last minute (`upd`/`age`, now sent with playing media players), or its state, position or title changed within the last minute as seen by the page. An Echo with a two-hour-old title stays out. The Spotify entity playing is trusted as before.

## v2.8.4: room starts without the Web API device list, Now Playing only while playing

Spotify's `GET /me/player/devices` lists only Web Player for this app, never the Echos, so v2.8.3's device wait could not succeed. The home server's Connect source (Home Assistant `select_source`) does work, so it is now the main path.

- Start order for a room: the receiver first (Family Room and Everywhere: on, and exactly `CBL/SAT`, selected, polled and rechecked); then, if the Web API lists the room's device, `PUT /me/player/play` there; otherwise, if the Spotify entity's `source_list` has the Connect name, `select_source`, wait up to about 5 s until the entity's `source` is that name, then `play_media` on the Spotify entity with the exact `media_content_id` (the context URI, or the track with the context and offset, as before). Only when the source is not in `source_list` is the fixed `play Spotify` sent, after which the device list and `source_list` are watched (about 8 s) and the same start runs on whichever appears first.
- Verification: the Spotify entity playing with that Echo as its source (or the Echo playing), then the item is confirmed (currently-playing, else the entity's `media_content_id` or title, else the Echo's title). It waits up to 12 s, with one `media_play` after the first 4 s. If it fails, the Echo is stopped, unless the requested item is in fact already playing, which is never stopped.
- Now Playing: the pop-up is up only while something plays. A pause by hand keeps it for 60 seconds on the same player; a stop, or a different paused player (an old Spotify title), closes it at once and never opens it.
- A followed playlist whose contents Spotify will not list (403 on `/items`) opens its header and Play All, and Play All uses the same start path.
- Routes: none added or changed. No new scopes.

## v2.8.3: playback hotfix (wake, then the exact item), live Now Playing from the Echo, Spotify-owned playlists only

- Starts: an Echo listed in `GET /me/player/devices` is played directly with `PUT /me/player/play?device_id=` and the exact URI (`context_uri` plus `offset` for a track inside an album or playlist, else `uris`); Alexa is not involved. An Echo that is not listed is woken with the fixed Alexa text `play Spotify` and nothing else (no song, album, playlist or artist name is ever put in a command; the title-based commands are gone), Home Assistant `select_source` on the Spotify entity is tried with the Connect name, `/me/player/devices` is polled about every 300 ms for up to about 8 s, and the exact item is played the moment the device appears. Everywhere and groups use the same approach. The log lists the device names Spotify returned (names only).
- A start counts only when `currently-playing` matches the requested item (the Echo's `media_title` is the fallback for a song); otherwise it fails fast with Not playing and the room's Echo is sent `stop`. Moving what is already playing to a Connect device the entity lists is still its `select_source` transfer.
- Now Playing: an Echo that is playing is the truth for its room. Its own `media_title`, `media_artist` and proxied picture are shown; the Spotify entity stands in only while it plays on that Echo. `GET /api/spotify/now` returns nothing when currently-playing is not playing, so no stale album, playlist or track is shown.
- Playlists: only playlists whose owner is Spotify (`owner.id === 'spotify'`) are hidden, in search and in the idle list. Playlists he owns, collaborates on, or follows from other users stay. `GET /me` is no longer read.
- Routes: none added or changed. No new scopes (v2.8.2's playback scopes are used); no reconnect needed. Remaining Alexa text: the fixed `stop`, the generic Play (`play Spotify` / `play music on <room>`), the stop of the old device before moving, and `play Spotify` as the wake.

## v2.8.2: Spotify Feb 2026 API fixes, reliable room starts, own playlists only

Spotify's February 2026 Development Mode changes broke detail pages and the Alexa-text start path.

- Detail: playlists use `GET /playlists/{id}/items` (entries are `item`; contents only for playlists he owns or collaborates on, a 403/404 gives an empty list). `artists/{id}/top-tracks` is gone, so an artist lists albums and singles only. Search asks for at most 10 per type. A tap on an album, playlist, artist or show always opens its detail page (header with art, title, subtitle, and Play All); when Spotify gives no contents the page is just the header and Play, never the room picker. `api_failed` log lines now carry the HTTP status.
- Starts: with a Web API sign-in the server lists `GET /me/player/devices`, matches the room by its Connect name, and sends `PUT /me/player/play?device_id=` with the album or playlist as `context_uri` (or the track `uris`), transferring first when Spotify answers 404. New scopes `user-read-playback-state` and `user-modify-playback-state`: Spotify must be reconnected once. When the device is not listed the Home Assistant Connect source path runs, then the Alexa text command as the last fallback, with a short verification window (8 s for the Web API, 12 s for text) so a start that does nothing fails in seconds with a clear message instead of hanging for 30 s. Spoken titles go through `cleanTitle` (parentheticals and punctuation removed).
- Receiver: ready only when the Denon source equals `DENON_SOURCE` (`CBL/SAT`); any other source, `Game` included, is selected and rechecked once before the play. The input is logged as `receiver_input=`.
- Playlists: only playlists he owns or collaborates on appear, in the search Playlists group and in the idle playlist list (`GET /me` once, cached; `owner.id === me.id || collaborative`). With none left, the group is omitted entirely. Without a Web API sign-in the integration's own browse tree is used and cannot be filtered by owner.
- Routes: none added or changed. The mock Spotify server mirrors the new endpoints and the restricted behavior.
