'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const { createApp } = require('./lib/app');

const PORT = Number(process.env.PORT) || 8080;
const HOSTS = ['smarthome.tflixapp.com'];
const mock = process.env.HA_MOCK === '1';

async function main() {
  let haUrl = process.env.HA_URL || 'http://192.168.1.162:8123';
  let haToken = process.env.HA_TOKEN || '';
  let mockHa = null;
  if (mock) {
    // Fixture mode never talks to a real Home Assistant: HA_URL and HA_TOKEN are ignored.
    const { startMockHa } = require('./lib/mock-ha');
    const { makeStateFixtures, withHomeCameras, withKitchenFan, withLiveShape, withoutKitchenGroup, withSpotify, withOnOffLight, withColorLight, withHouseGroup, withSecurity, withScenes } = require('./lib/state-fixture');
    // The saved home has two Google Nest cameras, which HA serves only a generic placeholder still for. The
    // fixture server gives them real pictures so the screen is useful; HA_MOCK_CAMERAS=nest keeps the live shape
    // (WebRTC only, placeholder still) for testing the stream path.
    // The other cameras of the real home are added as _clear and _fluent pairs; HA_MOCK_CLEAR=both|front|driveway|none
    // chooses which _clear entities exist (Home always shows the _fluent cameras; the Security popup prefers _clear and falls back to _fluent). They serve
    // real stills only, so tiles fill at once; HA_MOCK_STREAMS=1 gives them the stream types the real ones report
    // (hls for _clear, hls and web_rtc for _fluent).
    const base = makeStateFixtures();
    // HA_MOCK_FAN=live|full|speed|minimal sets what the Kitchen Table Fan advertises (default: the live shape, speed and presets).
    const { fx: withCams, cameraTypes } = withHomeCameras(base, { clear: process.env.HA_MOCK_CLEAR || 'both' });
    // HA_MOCK_ONOFF_LIGHT=1 makes the Kitchen Island Lights an on/off-only light (no brightness).
    const live = withLiveShape(withCams);
    const withFan = process.env.HA_MOCK_FAN ? withKitchenFan(live, process.env.HA_MOCK_FAN) : live;
    // HA_MOCK_COLOR_LIGHT=1 gives the Island Lights color temperature and color.
    const lit = process.env.HA_MOCK_ONOFF_LIGHT === '1' ? withOnOffLight(withFan) : withFan;
    const colored = process.env.HA_MOCK_COLOR_LIGHT === '1' ? withColorLight(lit) : lit;
    // HA_MOCK_SPOTIFY_SEARCH=1 also advertises SEARCH_MEDIA. HA_MOCK_SPOTIFY=playing|paused|idle gives Spotify an active Connect session (default: the idle shell, no source list).
    const spotted = process.env.HA_MOCK_SPOTIFY ? withSpotify(colored, process.env.HA_MOCK_SPOTIFY, { search: process.env.HA_MOCK_SPOTIFY_SEARCH === '1' }) : colored;
    // HA_MOCK_KITCHEN_GROUP=none removes the Kitchen light group, so the Kitchen pill uses its virtual group.
    const noKitchen = process.env.HA_MOCK_KITCHEN_GROUP === 'none' ? withoutKitchenGroup(spotted) : spotted;
    // HA_MOCK_LIGHTS_GROUP=house adds a whole-house light group, which the Lights pill then controls (default: none, like the live home).
    const housed = process.env.HA_MOCK_LIGHTS_GROUP === 'house' ? withHouseGroup(noKitchen) : noKitchen;
    // HA_MOCK_SECURITY=locks|alarm|alarm_code|both adds locks and an alarm panel (the live home has neither; the code is 1234).
    const secured = process.env.HA_MOCK_SECURITY ? withSecurity(housed, process.env.HA_MOCK_SECURITY) : housed;
    // HA_MOCK_SCENES=1 adds scenes named Arrive Home, Wake Up and Leave Home (the live home has none, so Home shows placeholders).
    const fx = process.env.HA_MOCK_SCENES === '1' ? withScenes(secured) : secured;
    const nest = process.env.HA_MOCK_CAMERAS === 'nest';
    const cameras = {
      ...(nest ? {} : Object.fromEntries(base.states.filter((s) => s.entity_id.startsWith('camera.')).map((s) => [s.entity_id, { types: [], still: 'real' }]))),
      ...(process.env.HA_MOCK_STREAMS === '1' ? cameraTypes : Object.fromEntries(Object.keys(cameraTypes).map((id) => [id, { types: [], still: 'real' }]))),
    };
    mockHa = await startMockHa({ simulate: true, fixtures: fx, cameras, ...(['alarm_code', 'both'].includes(process.env.HA_MOCK_SECURITY) ? { codes: { 'alarm_control_panel.home_alarm': '1234' } } : {}) });
    haUrl = mockHa.url; haToken = mockHa.token;
    // HA_MOCK_SUN=day|night|missing sets sun.sun at start; SIGUSR2 flips it while running.
    if (process.env.HA_MOCK_SUN) mockHa.setSun(process.env.HA_MOCK_SUN);
    process.on('SIGUSR2', () => {
      const cur = mockHa.states.get('sun.sun');
      mockHa.setSun(cur && cur.state === 'below_horizon' ? 'day' : 'night');
    });
    console.log('[smarthome] HA_MOCK=1: serving fixture data');
  }
  // Spotify Web API (catalog search): PKCE with a client ID only. Fixture mode talks to a local stand-in, never to Spotify.
  const redirectUri = process.env.SPOTIFY_REDIRECT_URI || `https://${HOSTS[0]}/api/spotify/callback`;
  let spotifyWeb = {
    clientId: (process.env.SPOTIFY_CLIENT_ID || '').trim(), redirectUri, market: (process.env.SPOTIFY_MARKET || 'US').trim(),
    tokenFile: process.env.SPOTIFY_TOKEN_FILE || path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'spotify.json'),
  };
  let mockSpotify = null;
  if (mock && process.env.HA_MOCK_SPOTIFY_WEB) {
    const { startMockSpotify } = require('./lib/mock-spotify');
    mockSpotify = await startMockSpotify();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smarthome-spotify-'));
    const tokenFile = path.join(dir, 'spotify.json');
    // HA_MOCK_SPOTIFY_WEB=connected starts signed in; anything else starts signed out and the Connect control works end to end.
    // HA_MOCK_SPOTIFY_WEB=noscope is signed in with a token that lacks playlist-read-private.
    mockSpotify.behave.noPlaylistScope = process.env.HA_MOCK_SPOTIFY_WEB === 'noscope';
    if (['connected', 'noscope'].includes(process.env.HA_MOCK_SPOTIFY_WEB)) fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: mockSpotify.issueRefresh() }), { mode: 0o600 });
    spotifyWeb = { clientId: mockSpotify.clientId, redirectUri: `http://127.0.0.1:${PORT}/api/spotify/callback`, market: 'US', tokenFile, accountsUrl: mockSpotify.accountsUrl, apiUrl: mockSpotify.apiUrl };
  } else if (mock) spotifyWeb = { ...spotifyWeb, clientId: '' };
  // v2.9.247: HA_MOCK_GOOGLE=1 points the Calendar at a local stand-in for Google (lib/mock-google.js): sign-in answers as Alex, then Sam.
  // HA_MOCK_GOOGLE=connected starts with the client set up and both of them signed in.
  let calendarMock = null;
  if (mock && process.env.HA_MOCK_GOOGLE) {
    const { startMockGoogle } = require('./lib/mock-google');
    const g = await startMockGoogle();
    calendarMock = { g, opts: { authUrl: g.authUrl, tokenUrl: g.tokenUrl, revokeUrl: g.revokeUrl, apiUrl: g.apiUrl } };
  }
  // Harmony is optional and both values are needed; with either unset the receiver is driven directly.
  const harmonyEntity = (process.env.HARMONY_REMOTE_ENTITY || '').trim();
  const harmonyActivity = (process.env.HARMONY_AUDIO_ACTIVITY || '').trim();
  if (!!harmonyEntity !== !!harmonyActivity) console.warn('[smarthome] HARMONY_REMOTE_ENTITY and HARMONY_AUDIO_ACTIVITY must both be set; using the direct receiver path');
  // Fixture mode keeps its settings in a fresh temporary folder unless DATA_DIR is set, so one fixture run never seeds another's rooms.
  const dataDir = process.env.DATA_DIR || (mock ? fs.mkdtempSync(path.join(os.tmpdir(), 'smarthome-mock-')) : path.join(process.cwd(), 'data'));
  const app = createApp({
    haUrl, haToken, mock, hosts: HOSTS, pin: process.env.REMOTE_PIN, secret: process.env.REMOTE_SECRET, spotifyWeb,
    calendarRedirect: calendarMock ? `http://127.0.0.1:${PORT}/api/calendar/callback` : (process.env.CALENDAR_REDIRECT_URI || `https://${HOSTS[0]}/api/calendar/callback`),
    ...(calendarMock ? { calendarOptions: calendarMock.opts } : {}),
    lightsGroup: (process.env.LIGHTS_GROUP_ENTITY || '').trim(),
    homeRoom: process.env.HOME_ROOM || '',
    dataDir,
    ...(harmonyEntity && harmonyActivity ? { harmony: { entity: harmonyEntity, activity: harmonyActivity } } : {}),
  });
  app.start();
  await app.listen(PORT, '0.0.0.0');
  console.log(`[smarthome] listening on :${PORT}`);
  if (calendarMock && process.env.HA_MOCK_GOOGLE === 'connected') {
    // set the client up and sign Alex and Sam in, through the same routes Settings uses
    const base = `http://127.0.0.1:${PORT}`; const J = { 'Content-Type': 'application/json' };
    await fetch(`${base}/api/calendar/client`, { method: 'PUT', headers: J, body: JSON.stringify({ clientId: calendarMock.g.clientId, clientSecret: calendarMock.g.clientSecret }) });
    for (let i = 0; i < 2; i++) {
      const { url } = await (await fetch(`${base}/api/calendar/connect`, { method: 'POST', headers: J, body: '{}' })).json();
      const back = (await fetch(url, { redirect: 'manual' })).headers.get('location');
      await fetch(back, { redirect: 'manual' });
    }
    console.log('[smarthome] HA_MOCK_GOOGLE=connected: two calendar accounts signed in');
  }
  const stop = () => { app.close().finally(() => { if (mockHa) mockHa.close(); if (mockSpotify) mockSpotify.close(); process.exit(0); }); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((e) => { console.error('[smarthome] fatal', e && e.message); process.exit(1); });
