'use strict';
// The header pills, the pill lists and the Kitchen All Off endpoint, without a browser: the pure summary functions on the
// live-shaped fixture, the allowlist behind /api/off, and its calls against the mock Home Assistant.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildModel } = require('../lib/model');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { bulkTargets } = require('../lib/bulk');
const { KITCHEN_LIGHTS } = require('../lib/lights');
const { createApp } = require('../lib/app');
const { startMockHa } = require('../lib/mock-ha');

const pub = (f) => pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href;
let S; let L; let live;
before(async () => {
  S = await import(pub('summary.js'));
  L = await import(pub('layout.js'));
  live = () => JSON.parse(JSON.stringify(buildModel(withLiveShape(makeStateFixtures())).entities));
});

const view = (over) => ({ domain: 'climate', name: 'Main Floor', state: 'heat', attrs: {}, ...over });

test('thermostat pill text: only the current temperature, rounded; nothing without one', () => {
  const t = (state, attrs, extra) => S.climateText(view({ state, attrs, ...extra }));
  assert.equal(t('heat', { current_temperature: 71, temperature: 72 }), '71°');
  assert.equal(t('cool', { current_temperature: 76.4, temperature: 73 }), '76°');
  assert.equal(t('off', { current_temperature: 70.5, temperature: 72 }), '71°');
  assert.equal(t('heat_cool', { current_temperature: 71, target_temp_low: 68, target_temp_high: 74 }), '71°');
  assert.equal(t('fan_only', { current_temperature: 69 }), '69°');
  for (const state of ['heat', 'off', 'cool', 'heat_cool']) assert.equal(/Heat|Cool|Off|Auto|–|·/.test(t(state, { current_temperature: 71, temperature: 72, target_temp_low: 68, target_temp_high: 74 })), false, state);
  assert.equal(t('heat', { temperature: 72 }), '', 'no current temperature, no text, no setpoint');
  assert.equal(t('heat', { current_temperature: null, temperature: 72 }), '');
  assert.equal(t('heat', { current_temperature: 'unknown' }), '');
  assert.equal(t('heat', {}, { state: 'unavailable' }), '');
});

test('Home climateName uses the full friendly name and only trims a trailing Thermostat', () => {
  assert.equal(S.climateName({ name: 'Main Floor' }), 'Main Floor');
  assert.equal(S.climateName({ name: 'Main Floor Thermostat' }), 'Main Floor');
  assert.equal(S.climateName({ full: 'Main Floor Thermostat', name: 'Thermostat' }), 'Main Floor');
  assert.equal(S.climateName({ name: 'Thermostat' }), 'Thermostat');
  assert.equal(S.climateName({ name: '  Thermostat  ' }), 'Thermostat');
  assert.equal(S.climateName({ name: '' }), '');
  assert.equal(S.climateName(null), '');
});

test('a thermostat pill with no current temperature keeps its name only; one that is unavailable with none is hidden', () => {
  const e = live();
  const c = e['climate.main_floor'];
  e['climate.main_floor'] = { ...c, attrs: { ...c.attrs, current_temperature: undefined } };
  assert.deepEqual(S.pillStates(e, []).main, { id: 'climate.main_floor', value: '', hidden: false });
  e['climate.main_floor'] = { ...c, state: 'unavailable', attrs: { ...c.attrs, current_temperature: undefined } };
  assert.equal(S.pillStates(e, []).main.hidden, true);
  assert.equal(S.pillStates(live(), []).main.value, '74°');
});

test('the Second Floor pill finds its thermostat by configured id, then by name, and hides when there is none', () => {
  const e = live();
  assert.equal(L.CLIMATE_PILLS[0].id, 'climate.main_floor');
  assert.equal(L.CLIMATE_PILLS[1].id, 'climate.upstairs');
  let st = S.pillStates(e, []);
  assert.deepEqual([st.main.id, st.second.id], ['climate.main_floor', 'climate.upstairs']);
  assert.equal(st.main.value, '74°');
  assert.equal(st.second.value, '72°');

  const renamed = live();
  renamed['climate.attic_zone'] = { ...renamed['climate.upstairs'], id: 'climate.attic_zone', name: '2nd Floor Zone' };
  delete renamed['climate.upstairs'];
  assert.equal(S.pillStates(renamed, []).second.id, 'climate.attic_zone', 'found by friendly name');
  const byId = live();
  byId['climate.second_floor'] = { ...byId['climate.upstairs'], id: 'climate.second_floor', name: 'Thermostat' };
  delete byId['climate.upstairs'];
  assert.equal(S.pillStates(byId, []).second.id, 'climate.second_floor', 'found by entity id');
  const both = live();
  both['climate.upstairs_2'] = { ...both['climate.upstairs'], id: 'climate.upstairs_2' };
  assert.equal(S.pillStates(both, []).second.id, 'climate.upstairs', 'the configured id wins');

  const none = live();
  delete none['climate.upstairs'];
  st = S.pillStates(none, []);
  assert.equal(st.second.hidden, true);
  assert.equal(st.main.hidden, false);
  delete none['climate.main_floor'];
  assert.equal(S.pillStates(none, []).main.hidden, true);
  const lonely = live();
  delete lonely['climate.upstairs'];
  lonely['climate.hall'] = { ...lonely['climate.main_floor'], id: 'climate.hall', name: 'Hall' };
  assert.equal(S.pillStates(lonely, []).second.hidden, true, 'an unrelated thermostat does not stand in');
});

test('the pills are exactly Main Floor, Second Floor, Lights, Music, Security, in that order; no Kitchen, Fans or room pills', () => {
  assert.deepEqual(S.PILLS.map((p) => [p.key, p.name]), [['main', 'Main Floor'], ['second', 'Second Floor'], ['lights', 'Lights'], ['audio', 'Music'], ['security', 'Security']]);
  assert.deepEqual(Object.keys(S.pillStates(live(), ['camera.a'], { group: null, members: [] })), ['main', 'second', 'lights', 'audio', 'security']);
  for (const gone of ['kitchen', 'fans', 'media']) assert.equal(S.PILLS.some((p) => p.key === gone), false, gone);
});

test('the Lights pill counts the lights in its group that are on, never unavailable ones, and says Off when none are', () => {
  const kitchen = ['light.kitchen_island_lights', 'light.kitchen_table_light'];
  const grp = { group: null, members: kitchen };
  const e = live();
  const on = kitchen.filter((id) => e[id].state === 'on').length;
  assert.equal(S.pillStates(e, [], grp).lights.value, on ? `${on} On` : 'Off');
  for (const id of kitchen) e[id].state = 'on';
  assert.equal(S.pillStates(e, [], grp).lights.value, '2 On');
  e[kitchen[0]].state = 'unavailable';
  assert.equal(S.pillStates(e, [], grp).lights.value, '1 On');
  e[kitchen[1]].state = 'off';
  assert.equal(S.pillStates(e, [], grp).lights.value, 'Off');
  assert.equal(S.pillStates(e, [], grp).lights.hidden, false);
  for (const id of kitchen) delete e[id];
  assert.equal(S.pillStates(e, [], grp).lights.hidden, true, 'no member exists: hidden');
  const unlisted = live();
  unlisted['light.house'] = { id: 'light.house', domain: 'light', name: 'House', state: 'on', attrs: { group: true, caps: { dim: true } } };
  assert.equal(S.pillStates(unlisted, [], { group: 'light.house', members: [] }).lights.value, 'On', 'a group whose members are not listed shows its own state');
});

test('Music and the media helpers: non-Plex players that are playing are counted, paused ones listed, Plex never', () => {
  const e = live();
  const media = Object.values(e).filter((v) => v.domain === 'media_player');
  assert.equal(media.length, 279);
  assert.equal(media.filter((v) => v.id.startsWith('media_player.plex_')).length, 254);
  const playing = media.filter((v) => !v.id.startsWith('media_player.plex_') && v.state === 'playing');
  assert.equal(S.playingList(e).length, playing.length);
  assert.ok(S.players(e).every((v) => !v.id.startsWith('media_player.plex_') && v.state !== 'unavailable'));

  e['media_player.plex_plex_for_android_tv_4k_tv'].state = 'playing';
  e['media_player.plex_cast_extra'] = { ...e['media_player.plex_plex_for_android_tv_4k_tv'], id: 'media_player.plex_cast_extra', state: 'playing' };
  assert.equal(S.playingList(e).length, playing.length, 'Plex sessions never count');
  assert.equal(S.listablePlayers(e).some((v) => v.id.startsWith('media_player.plex_')), false, 'nor list');

  const names = S.listablePlayers(e).map((v) => v.name);
  assert.equal(names.filter((n) => n === 'SHIELD').length, 2, 'duplicate names stay as two rows');
  e['media_player.onkyo_tx_rz50_62910f_2'].state = 'paused';
  assert.ok(S.listablePlayers(e).some((v) => v.id === 'media_player.onkyo_tx_rz50_62910f_2'), 'paused players are listed');
  assert.equal(S.listablePlayers(e).some((v) => v.state === 'unavailable'), false);
  assert.equal(S.listablePlayers(e).some((v) => v.state === 'idle' || v.state === 'off'), false);
});

test('pills hide when nothing real is behind them', () => {
  const e = live();
  const cams = ['camera.a', 'camera.b'];
  let st = S.pillStates(e, cams);
  assert.deepEqual([st.security.value, st.security.hidden], ['2 Cameras', false]);
  assert.equal(S.pillStates(e, ['camera.a']).security.value, '1 Camera');
  assert.equal(S.pillStates(e, []).security.hidden, true);
  const lone = { 'light.g': { id: 'light.g', domain: 'light', name: 'G', state: 'on', attrs: { group: true } } };
  assert.equal(S.pillStates(lone, [], { group: null, members: [] }).lights.hidden, true, 'no group and no members: nothing to control');
});

test('278-scale: summarizing a busy home is fast and the pill values are stable', () => {
  const e = live();
  const t0 = process.hrtime.bigint();
  let last;
  for (let i = 0; i < 200; i++) last = JSON.stringify(S.pillStates(e, ['camera.a']));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / 200;
  assert.ok(ms < 5, `one summary takes ${ms.toFixed(2)} ms`);
  assert.equal(last, JSON.stringify(S.pillStates(e, ['camera.a'])));
});

test('the Kitchen plate lists the two lights and the fan from rooms.json; the virtual group stays on the server', () => {
  assert.deepEqual([...KITCHEN_LIGHTS].sort(), ['light.kitchen_island_lights', 'light.kitchen_table_light']);
  assert.equal(L.KITCHEN_ALL_OFF, undefined, 'the Kitchen All Off list is gone');
  assert.equal(L.KITCHEN_LIGHTS, undefined, 'the virtual group lives on the server only');
  assert.equal(L.KITCHEN, undefined, 'Home no longer has Kitchen tiles');
  const { loadRooms } = require('../lib/rooms');
  assert.deepEqual(loadRooms().kitchen.switches.map((x) => x.entity), ['light.kitchen_island_lights', 'light.kitchen_table_light', 'fan.kitchen_table']);
});

test('bulkTargets: only the lights and fans scopes exist; the Kitchen scope is gone', () => {
  const e = live();
  e['light.kitchen_island_lights'].state = 'on';
  e['light.kitchen_table_light'].state = 'on';
  e['fan.kitchen_table'].state = 'on';
  e['switch.kitchen_table_panel_sound'].state = 'on';
  assert.equal(bulkTargets('kitchen', e), null);
  assert.equal(bulkTargets('everything', e), null);
  assert.equal(bulkTargets('', e), null);
  assert.deepEqual(bulkTargets('lights', e).map((t) => t.domain), ['light']);
  assert.equal(bulkTargets('lights', e)[0].ids.includes('light.kitchen_lights'), false, 'groups are skipped');
  e['fan.ceiling_fan'].state = 'on';
  assert.deepEqual(bulkTargets('fans', e)[0].ids.sort(), ['fan.ceiling_fan', 'fan.kitchen_table']);
});

let mock; let app; let url;
before(async () => {
  mock = await startMockHa({ simulate: false, fixtures: withLiveShape(makeStateFixtures()) });
  const quiet = { log() {}, warn() {}, error() {} };
  app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet });
  app.start();
  url = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
  await new Promise((r) => setTimeout(r, 400));
});
after(async () => { if (app) await app.close(); if (mock) await mock.close(); });

const post = (body) => fetch(`${url}/api/off`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const turnOffs = () => mock.calls.filter((c) => c.service === 'turn_off');

test('POST /api/off kitchen is refused and touches nothing', async () => {
  mock.setState('light.kitchen_island_lights', { state: 'on' });
  mock.setState('fan.kitchen_table', { state: 'on' });
  await new Promise((r) => setTimeout(r, 200));
  mock.calls.length = 0;
  const r = await post({ scope: 'kitchen' });
  assert.equal(r.status, 400);
  assert.deepEqual(mock.calls, []);
  assert.equal(mock.states.get('light.kitchen_island_lights').state, 'on');
  assert.equal(mock.states.get('fan.kitchen_table').state, 'on');
  mock.setState('fan.kitchen_table', { state: 'off' });
  mock.setState('light.kitchen_island_lights', { state: 'off' });
});

test('POST /api/off lights and fans skip groups and unavailable devices; bad scopes and bodies are refused', async () => {
  await new Promise((r) => setTimeout(r, 1000));
  mock.setState('light.kitchen_lights', { state: 'on' });
  mock.setState('light.office', { state: 'on' });
  mock.setState('fan.ceiling_fan', { state: 'on' });
  await new Promise((r) => setTimeout(r, 200));
  mock.calls.length = 0;
  assert.equal((await post({ scope: 'lights' })).status, 200);
  const calls = mock.calls.map((c) => `${c.domain}.${c.service}:${c.data.entity_id}`);
  assert.ok(calls.length >= 1 && calls.every((c) => c.startsWith('light.turn_off:light.')));
  assert.equal(calls.includes('light.turn_off:light.kitchen_lights'), false, 'the group is not sent');
  assert.equal(calls.includes('light.turn_off:light.office'), true);
  assert.equal(mock.states.get('light.kitchen_lights').state, 'on');
  await new Promise((r) => setTimeout(r, 1000));
  mock.calls.length = 0;
  assert.equal((await post({ scope: 'fans' })).status, 200);
  assert.deepEqual(mock.calls.map((c) => `${c.domain}:${c.data.entity_id}`), ['fan:fan.ceiling_fan']);

  mock.calls.length = 0;
  for (const bad of [{ scope: 'media' }, { scope: 'all' }, { scope: 'kitchen', ids: ['media_player.x'] }, {}, [], { scope: 5 }, 'not json']) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(mock.calls.length, 0);
  const get = await fetch(`${url}/api/off`);
  assert.equal(get.status, 404);
  const cross = await fetch(`${url}/api/off`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{"scope":"lights"}' });
  assert.equal(cross.status, 403);
});

// ---- Music pill and the Speakers & TVs now-playing text ----

test('the audio rooms on the client match the server allowlist', () => {
  const A = require('../lib/audio');
  assert.deepEqual(L.AUDIO_ROOMS.map((r) => [r.id, r.entity, !!r.receiver]), A.ROOMS.map((r) => [r.id, r.entity, !!r.receiver]));
  assert.equal(L.AUDIO_DENON, A.DENON);
  assert.equal(L.AUDIO_SOURCE, A.DENON_SOURCE);
  assert.equal(L.AUDIO_EVERYWHERE, A.EVERYWHERE);
});

test('Music pill: Playing when a live Echo or Spotify plays, never because of the Denon source, otherwise Idle; hidden with no live Echo', () => {
  const e = live();
  const text = () => S.pillStates(e, []).audio;
  assert.deepEqual(text(), { value: 'Idle', hidden: false }, 'idle Echos, Denon on Game');
  e['media_player.study'].state = 'playing';
  assert.equal(text().value, 'Playing');
  e['media_player.study'].state = 'paused';
  assert.equal(text().value, 'Idle', 'paused is not playing');
  e['media_player.study'].state = 'unavailable';
  e['media_player.family_room_echo'].state = 'playing';
  assert.equal(text().value, 'Playing');
  e['media_player.family_room_echo'].state = 'idle';
  const d = e['media_player.denon_avr_s760h'];
  d.attrs.source = 'CBL/SAT';
  assert.equal(text().value, 'Idle', 'the receiver stays on CBL/SAT after a stop, so it says nothing about playback');
  d.state = 'playing';
  assert.equal(text().value, 'Idle');
  d.state = 'off';
  assert.equal(text().value, 'Idle', 'Denon off');
  d.state = 'on';
  d.attrs.source = 'Game';
  assert.equal(text().value, 'Idle', 'Denon on another source');
  e['media_player.everywhere_2'].state = 'playing';
  assert.equal(text().value, 'Idle', 'the unavailable-by-design Everywhere entity and Plex never count');
  for (const r of L.AUDIO_ROOMS) e[r.entity].state = 'unavailable';
  assert.deepEqual(text(), { value: 'Idle', hidden: true });
  assert.equal(S.liveRooms(e).length, 0);
});

test('the media view carries the dynamic play, pause and next bits from supported_features', () => {
  const m = buildModel(withLiveShape(makeStateFixtures()));
  assert.deepEqual([m.entities['media_player.study'].attrs.caps.pauseBit, m.entities['media_player.study'].attrs.caps.playBit, m.entities['media_player.study'].attrs.caps.next], [false, false, false]);
  const fx = withLiveShape(makeStateFixtures());
  const st = fx.states.find((s) => s.entity_id === 'media_player.study');
  st.state = 'playing';
  st.attributes = { ...st.attributes, supported_features: 5644 | 16384 | 1 | 32, media_title: 'T', media_artist: 'A', entity_picture: '/api/media_player_proxy/media_player.study?token=SECRET&cache=1' };
  const v = buildModel(fx).entities['media_player.study'];
  assert.deepEqual([v.attrs.caps.pauseBit, v.attrs.caps.playBit, v.attrs.caps.next], [true, true, true]);
  assert.match(v.attrs.art, /^\/api\/media\/media_player\.study\?v=/);
  assert.ok(!JSON.stringify(v).includes('SECRET') && !JSON.stringify(v).includes('entity_picture'));
});

test('Spotify counts as a player only when no listed device already shows its track; Spotify playing turns the audio pill to Playing', () => {
  const sp = 'media_player.family_room_bosley_spotify';
  const e = live();
  for (const v of Object.values(e)) if (v.domain === 'media_player' && v.state === 'playing') v.state = 'idle';
  const track = { media_title: 'Midnight City', media_artist: 'M83' };
  assert.equal(S.playingList(e).length, 0);
  e[sp] = { ...e[sp], state: 'playing', attrs: { ...e[sp].attrs, ...track } };
  assert.equal(S.playingList(e).length, 1, 'alone, it is the one player');
  assert.equal(S.pillStates(e, []).audio.value, 'Playing');
  e['media_player.family_room_echo'] = { ...e['media_player.family_room_echo'], state: 'playing', attrs: { ...e['media_player.family_room_echo'].attrs, ...track } };
  assert.equal(S.playingList(e).length, 1, 'the Echo mirrors it: still one');
  assert.deepEqual(S.listablePlayers(e).map((v) => v.id), ['media_player.family_room_echo']);
  e[sp] = { ...e[sp], attrs: { ...e[sp].attrs, media_title: 'Genesis' } };
  assert.equal(S.playingList(e).length, 2, 'a different track on each is two players');
  e[sp] = { ...e[sp], state: 'idle', attrs: { ...e[sp].attrs, media_title: undefined } };
  e['media_player.family_room_echo'] = { ...e['media_player.family_room_echo'], state: 'idle' };
  assert.equal(S.pillStates(e, []).audio.value, 'Idle');
});

test('the Home hub Climate glance lists each floor temperature and a mode from the live action or HVAC mode', () => {
  const g = S.climateGlance(live());
  assert.deepEqual(g.items.map((it) => [it.name, it.temp]), [['Main Floor', '74°'], ['Second Floor', '72°']]);
  assert.equal(g.mode, 'heat');

  const cooling = live();
  cooling['climate.main_floor'].attrs.hvac_action = 'cooling';
  cooling['climate.main_floor'].state = 'cool';
  assert.equal(S.climateGlance(cooling).mode, 'cool');

  const auto = live();
  auto['climate.main_floor'].state = 'heat_cool';
  auto['climate.upstairs'].state = 'heat_cool';
  auto['climate.main_floor'].attrs.hvac_action = 'idle';
  auto['climate.upstairs'].attrs.hvac_action = 'idle';
  assert.equal(S.climateGlance(auto).mode, 'auto');

  const empty = S.climateGlance({});
  assert.deepEqual(empty.items, []);
  assert.equal(empty.mode, '');
});
