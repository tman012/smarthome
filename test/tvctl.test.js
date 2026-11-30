'use strict';
// TV's remote (v2.9.107): what each tap becomes, and that nothing else can get through. No device is touched: Home Assistant and Plex are
// the in-process mocks (lib/mock-ha.js, test/mock-plex.js), which only record the calls.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../lib/app');
const TVC = require('../lib/tvctl');
const { startMockHa } = require('../lib/mock-ha');
const { makeStateFixtures, withLiveShape } = require('../lib/state-fixture');
const { startMockPlex, episodeSession } = require('./mock-plex');

const req = (port, method, p, body, headers = {}) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : '';
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), Origin: `http://127.0.0.1:${port}`, Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
    const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { const text = Buffer.concat(c).toString(); resolve({ status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() }); });
  });
  r.on('error', reject); r.end(data);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the profiles and plans, from plain states ----
const S = (state, attributes = {}) => ({ state, attributes });
const FAM_STATES = {
  'media_player.android_tv_192_168_1_126': S('playing', { supported_features: 153529 }),
  'media_player.denon_avr_s760h': S('on', { volume_level: 0.27, is_volume_muted: false }),
  'remote.family_room_shield': S('on', { current_activity: 'com.nostalgiatv' }),
  'remote.harmony_hub': S('off', { current_activity: 'PowerOff' }),
};
const famProf = (over = {}) => TVC.profile('family_room', [], (id) => ({ ...FAM_STATES, ...over })[id]);

test('Family Room: every control is the one command Taylor named', () => {
  const p = famProf();
  assert.equal(p.kind, 'harmony');
  assert.deepEqual({ power: p.caps.power, on: p.caps.on, vol: p.caps.vol, dpad: p.caps.dpad, pp: p.caps.pp, playing: p.caps.playing }, { power: true, on: true, vol: 'level', dpad: true, pp: true, playing: true });
  assert.deepEqual(p.caps.apps.map((a) => a.k), ['youtube', 'nostalgia', 'livetv']);
  const one = (a, v) => { const x = TVC.plan(p, a, v); assert.ok(x, a); assert.equal(x.calls.length, 1, a); assert.ok(TVC.guard(p, x.calls[0]), `${a} passes the guard`); return x.calls[0]; };
  // power: Harmony, activity SHIELD TV; off is turn_off. The state it toggles comes from the SHIELD and the Denon, never the hub.
  assert.deepEqual(one('power', 'on'), { domain: 'remote', service: 'turn_on', data: { entity_id: 'remote.harmony_hub', activity: 'SHIELD TV' } });
  assert.deepEqual(one('power', 'off'), { domain: 'remote', service: 'turn_off', data: { entity_id: 'remote.harmony_hub' } });
  assert.equal(one('power').service, 'turn_off', 'on (by the SHIELD and the Denon) toggles to off, whatever the hub says');
  const idle = famProf({ 'media_player.android_tv_192_168_1_126': S('off', { supported_features: 153529 }), 'media_player.denon_avr_s760h': S('off', { volume_level: 0.27 }) });
  assert.equal(idle.caps.on, false);
  assert.equal(TVC.plan(idle, 'power').calls[0].service, 'turn_on');
  // volume and mute: Harmony to the Denon
  assert.deepEqual(one('vol_up').data, { entity_id: 'remote.harmony_hub', device: 'Denon AV Receiver', command: 'VolumeUp', num_repeats: 1, delay_secs: 0.1 });
  assert.equal(one('vol_down', 3).data.command, 'VolumeDown');
  assert.equal(one('vol_down', 3).data.num_repeats, 3);
  assert.equal(one('vol_up', 99).data.num_repeats, 5, 'a batch is at most five presses');
  assert.deepEqual(one('mute').data, { entity_id: 'remote.harmony_hub', device: 'Denon AV Receiver', command: 'Mute' });
  // direction keys: straight to the SHIELD
  const keys = { up: 'DPAD_UP', down: 'DPAD_DOWN', left: 'DPAD_LEFT', right: 'DPAD_RIGHT', ok: 'DPAD_CENTER', back: 'BACK', home: 'HOME', menu: 'MENU' };
  for (const [a, k] of Object.entries(keys)) assert.deepEqual(one(a).data, { entity_id: 'remote.family_room_shield', command: k, num_repeats: 1 }, a);
  // transport: the SHIELD's media_player
  assert.deepEqual(one('play_pause'), { domain: 'media_player', service: 'media_pause', data: { entity_id: 'media_player.android_tv_192_168_1_126' } });
  assert.equal(TVC.plan(famProf({ 'media_player.android_tv_192_168_1_126': S('paused', { supported_features: 153529 }) }), 'play_pause').calls[0].service, 'media_play');
  assert.equal(one('next').service, 'media_next_track');
  assert.equal(one('prev').service, 'media_previous_track');
  // apps: YouTube by its link on the SHIELD's remote; NostalgiaTV and Live TV by `am start` of the launcher activity through the SHIELD's ADB entity
  // (a bare package name as a remote activity is not a link: it was accepted and launched nothing in v2.9.107)
  assert.deepEqual(one('app', 'youtube'), { domain: 'remote', service: 'turn_on', data: { entity_id: 'remote.family_room_shield', activity: 'https://www.youtube.com' } });
  assert.deepEqual(one('app', 'nostalgia'), { domain: 'androidtv', service: 'adb_command', data: { entity_id: 'media_player.android_tv_192_168_1_126', command: 'am start -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -n com.nostalgiatv/.MainActivity' } });
  assert.equal(one('app', 'livetv').data.command, 'am start -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -n com.tiviglass.iptv/.MainActivity');
  for (const k of ['nostalgia', 'livetv']) assert.equal(TVC.guard(p, one('app', k)), true, k);
  assert.equal(TVC.plan(p, 'app', 'plex'), null, 'Plex is not offered: its app is not in the SHIELD list');
  assert.equal(TVC.plan(p, 'app', 'com.evil.app'), null);
  // there is no volume slider: nothing sets the level to a target, volume is the up and down steps only
  assert.equal(TVC.plan(p, 'vol_set', 0.4), null);
  assert.equal(TVC.ACTIONS.has('vol_set'), false);
  assert.equal(TVC.runVolume, undefined);
  assert.equal(TVC.plan(p, 'vol_up', 3).calls[0].data.num_repeats, 3);
  // at 0 dB a step up does nothing
  assert.equal(TVC.plan(famProf({ 'media_player.denon_avr_s760h': S('on', { volume_level: 0.8 }) }), 'vol_up').noop, true);
});

test('the guard lets only the fixed shapes through', () => {
  const p = famProf();
  const ok = { domain: 'remote', service: 'send_command', data: { entity_id: 'remote.harmony_hub', device: 'Denon AV Receiver', command: 'VolumeUp' } };
  assert.equal(TVC.guard(p, ok), true);
  for (const bad of [
    { ...ok, data: { ...ok.data, device: 'Samsung TV' } },
    { ...ok, data: { ...ok.data, command: 'PowerOff' } },
    { ...ok, data: { ...ok.data, entity_id: 'remote.other' } },
    { domain: 'remote', service: 'learn_command', data: { entity_id: 'remote.harmony_hub' } },
    { domain: 'remote', service: 'send_command', data: { entity_id: 'remote.family_room_shield', command: 'POWER' } },
    { domain: 'remote', service: 'send_command', data: { entity_id: 'remote.family_room_shield', command: 'HOME', device: 'x' } },
    { domain: 'remote', service: 'turn_on', data: { entity_id: 'remote.harmony_hub', activity: 'Watch Ugoos' } },
    { domain: 'remote', service: 'turn_on', data: { entity_id: 'remote.family_room_shield', activity: 'com.evil.app' } },
    { domain: 'remote', service: 'turn_off', data: { entity_id: 'remote.family_room_shield' } },
    { domain: 'remote', service: 'turn_on', data: { entity_id: 'remote.family_room_shield', activity: undefined } },
    { domain: 'androidtv', service: 'adb_command', data: { entity_id: 'media_player.android_tv_192_168_1_126', command: 'reboot' } },
    { domain: 'androidtv', service: 'adb_command', data: { entity_id: 'media_player.android_tv_192_168_1_126', command: 'am start -n com.evil.app/.Main' } },
    { domain: 'androidtv', service: 'adb_command', data: { entity_id: 'media_player.android_tv_192_168_1_126', command: 'am start -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -n com.nostalgiatv/.MainActivity; reboot' } },
    { domain: 'androidtv', service: 'adb_command', data: { entity_id: 'media_player.android_tv_192_168_1_126', command: 'am start -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -n com.nostalgiatv/.MainActivity', extra: 1 } },
    { domain: 'androidtv', service: 'download', data: { entity_id: 'media_player.android_tv_192_168_1_126', command: 'x' } },
    { domain: 'androidtv', service: 'adb_command', data: { entity_id: 'media_player.shield_2', command: 'am start -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -n com.nostalgiatv/.MainActivity' } },
    { domain: 'homeassistant', service: 'restart', data: { entity_id: 'media_player.android_tv_192_168_1_126' } },
    { domain: 'media_player', service: 'play_media', data: { entity_id: 'media_player.android_tv_192_168_1_126' } },
    { domain: 'media_player', service: 'media_pause', data: { entity_id: 'media_player.kitchen_echo' } },
    { domain: 'light', service: 'turn_off', data: { entity_id: 'light.family_room' } },
  ]) assert.equal(TVC.guard(p, bad), false, JSON.stringify(bad));
  assert.equal(TVC.plan(p, 'remote.send_command', 'x'), null);
  assert.equal(TVC.plan(p, 'toString', 'x'), null);
});

test('another room shows only what its TV advertises', () => {
  const st = (m) => (id) => m[id];
  // an Office TV with pause, turn on and off: transport and power, nothing else
  const off = TVC.profile('office', [{ id: 'media_player.office_tv', source: 'Home Assistant', state: '' }], st({ 'media_player.office_tv': S('off', { supported_features: 385 }) }));
  assert.equal(off.kind, 'ha');
  assert.deepEqual({ power: off.caps.power, vol: off.caps.vol, mute: off.caps.mute, dpad: off.caps.dpad, pp: off.caps.pp, prev: off.caps.prev, apps: off.caps.apps.length }, { power: true, vol: '', mute: false, dpad: false, pp: true, prev: false, apps: 3 });
  assert.deepEqual(TVC.okActions(off).sort(), ['ok', 'play_pause', 'power'], 'the same remote for every room: it dims what this TV cannot do');
  assert.equal(TVC.plan(off, 'vol_up'), null);
  assert.equal(TVC.plan(off, 'up'), null);
  assert.equal(TVC.plan(off, 'app', 'youtube'), null);
  assert.equal(TVC.plan(off, 'seek_fwd'), null);
  assert.equal(TVC.plan(off, 'power', 'on').calls[0].service, 'turn_on');
  // a Chromecast with the Android TV remote: D-pad and volume steps; a volume-set TV: steps of 2%
  const cc = TVC.profile('master_bedroom', [{ id: 'media_player.chromecast', source: 'Home Assistant', state: 'playing' }], st({
    'media_player.chromecast': S('playing', { supported_features: 1465, volume_level: 0.3 }),
    'remote.chromecast': S('on', { current_activity: 'x' }),
  }));
  assert.equal(cc.caps.dpad, true);
  assert.equal(cc.caps.vol, 'step');
  assert.deepEqual(TVC.plan(cc, 'vol_up', 2).calls, [{ domain: 'remote', service: 'send_command', data: { entity_id: 'remote.chromecast', command: 'VOLUME_UP', num_repeats: 2, delay_secs: 0.1 } }], 'with an Android TV remote, volume is its keys');
  assert.equal(TVC.plan(cc, 'vol_set', 0.5), null);
  assert.deepEqual(TVC.plan(cc, 'left').calls[0], { domain: 'remote', service: 'send_command', data: { entity_id: 'remote.chromecast', command: 'DPAD_LEFT', num_repeats: 1 } });
  const lv = TVC.profile('x', [{ id: 'media_player.smart_tv', source: 'Home Assistant', state: '' }], st({ 'media_player.smart_tv': S('on', { supported_features: 397, volume_level: 0.3, is_volume_muted: false }) }));
  assert.equal(lv.caps.vol, 'level');
  assert.deepEqual(TVC.plan(lv, 'vol_up').calls[0].data, { entity_id: 'media_player.smart_tv', volume_level: 0.32 });
  assert.deepEqual(TVC.plan(lv, 'mute').calls[0].data, { entity_id: 'media_player.smart_tv', is_volume_muted: true });
  // an unavailable TV takes nothing
  const dead = TVC.profile('living_room', [{ id: 'media_player.living_room_tv', source: 'Home Assistant', state: 'unavailable' }], st({ 'media_player.living_room_tv': S('unavailable', { supported_features: 384 }) }));
  assert.equal(TVC.plan(dead, 'power', 'on'), null);
  // a Plex-only TV playing: Plex play/pause and the step buttons, plus its Home Assistant TV's own power and volume
  const px = TVC.profile('master_bedroom', [
    { id: 'plex:ac6bb-client', source: 'Plex', state: 'playing' },
    { id: 'media_player.smart_tv', source: 'Home Assistant', state: '' },
  ], st({ 'media_player.smart_tv': S('on', { supported_features: 397, volume_level: 0.3 }) }));
  assert.equal(px.kind, 'plex');
  assert.deepEqual({ pp: px.caps.pp, seek: px.caps.seek, prev: px.caps.prev, next: px.caps.next, power: px.caps.power, vol: px.caps.vol, dpad: px.caps.dpad }, { pp: true, seek: true, prev: false, next: false, power: true, vol: 'level', dpad: false });
  assert.deepEqual(TVC.plan(px, 'play_pause'), { calls: [], plex: { client: 'ac6bb-client', cmd: 'pause' } });
  assert.equal(TVC.plan(px, 'seek_back').plex.cmd, 'stepBack');
  assert.equal(TVC.plan(px, 'seek_fwd').plex.cmd, 'stepForward');
  assert.equal(TVC.plan(px, 'next'), null);
  const bare = TVC.profile('backyard', [{ id: 'plex:by', source: 'Plex', state: 'paused' }], st({}));
  assert.deepEqual({ kind: bare.kind, vol: bare.caps.vol, power: bare.caps.power, seek: bare.caps.seek }, { kind: 'plex', vol: '', power: false, seek: true });
  assert.equal(TVC.plan(bare, 'play_pause').plex.cmd, 'play');
});

const SMART = 'ac6bb0189a1e8331-com-plexapp-android';
async function stack(opts = {}) {
  const plex = await startMockPlex({ sessions: [episodeSession({ User: { title: 'tbosley02' }, thumb: '/library/metadata/5001/thumb/1', Player: { title: 'Smart TV', device: 'Smart TV', platform: 'Android', machineIdentifier: SMART, state: 'playing' } })] });
  const fx = withLiveShape(makeStateFixtures());
  const add = (entity_id, state, attributes) => fx.entities.push({ entity_id, area_id: null, device_id: null, disabled_by: null, hidden_by: null, entity_category: null, name: null, original_name: null, platform: 'fixture' }) && fx.states.push({ entity_id, state, attributes, last_changed: '2026-11-20T23:54:00+00:00', last_updated: '2026-11-20T23:54:00+00:00', context: { id: entity_id } });
  add('media_player.android_tv_192_168_1_126', 'playing', opts.screen
    ? { friendly_name: 'SHIELD ADB', device_class: 'tv', app_id: 'com.tiviglass.iptv', app_name: 'com.tiviglass.iptv', hdmi_input: null, adb_response: null, entity_picture: '/api/media_player_proxy/media_player.android_tv_192_168_1_126?token=t&cache=aaaa1111', supported_features: 153529 }
    : { friendly_name: 'SHIELD ADB', device_class: 'tv', media_title: 'Snowpiercer', app_name: 'NostalgiaTV', supported_features: 153529 });
  const den = fx.states.find((s) => s.entity_id === 'media_player.denon_avr_s760h');
  den.state = 'on'; den.attributes.volume_level = 0.27;
  const sh = fx.states.find((s) => s.entity_id === 'remote.family_room_shield');
  sh.attributes = { ...sh.attributes, current_activity: 'com.nostalgiatv' };
  const hub = fx.states.find((s) => s.entity_id === 'remote.harmony_hub');
  hub.state = 'off';
  const cc = fx.states.find((s) => s.entity_id === 'remote.chromecast'); cc.attributes = { ...cc.attributes, current_activity: 'x' };
  const mock = await startMockHa({ simulate: false, fixtures: fx, harmonyStepDb: opts.stepDb || 0.5, pngFrames: opts.pngFrames });
  const quiet = process.env.TVDBG ? console : { log() {}, warn() {}, error() {} };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-tvctl-'));
  const app = createApp({ haUrl: mock.url, haToken: mock.token, mock: true, hosts: [], pin: '', secret: '', log: quiet, plexUrl: plex.url, plexToken: plex.token, dataDir });
  app.start();
  const port = await app.listen(0, '127.0.0.1');
  for (let i = 0; i < 100; i += 1) {
    const ents = (await req(port, 'GET', '/api/state')).json;
    if (ents && ents.entities && ents.entities['media_player.android_tv_192_168_1_126']) break;
    await sleep(50);
  }
  const calls = () => mock.calls.filter((c) => c.domain === 'remote' || (c.domain === 'media_player' && c.data && /android_tv|chromecast|smart_tv|office_tv/.test(c.data.entity_id)));
  return { plex, mock, port, calls, async close() { await app.close(); await mock.close(); await plex.close(); } };
}
const ctl = (s, room, action, value) => req(s.port, 'POST', '/api/tvs/control', value === undefined ? { room, action } : { room, action, value });

test('/api/tvs/control: the Family Room taps go to Harmony and the SHIELD, and the state comes from the SHIELD and Denon', async () => {
  const s = await stack();
  try {
    let r = await req(s.port, 'GET', '/api/tvs/control?room=family_room');
    assert.equal(r.status, 200);
    assert.equal(r.json.kind, 'harmony');
    assert.equal(r.json.name, 'Family Room');
    assert.equal(r.json.caps.on, true, 'on because the SHIELD and Denon are on, though the hub says off');
    assert.equal('db' in r.json.caps, false, 'no dB readout');
    assert.equal(r.json.card.state, 'playing');
    assert.ok(!/token/i.test(r.text));
    const before = s.mock.calls.length;
    for (const [a, v] of [['up'], ['ok'], ['menu'], ['mute'], ['vol_up'], ['vol_down', 2], ['play_pause'], ['next'], ['app', 'youtube'], ['app', 'nostalgia'], ['app', 'livetv'], ['power', 'off'], ['power', 'on']]) {
      await sleep(450); // the same slow tap inside 400 ms is taken once
      r = await ctl(s, 'family_room', a, v);
      assert.equal(r.status, 200, a);
    }
    const sent = s.mock.calls.slice(before).map((c) => `${c.domain}.${c.service} ${c.data.entity_id} ${c.data.command || c.data.activity || ''} ${c.data.device || ''}`.trim());
    assert.deepEqual(sent, [
      'remote.send_command remote.family_room_shield DPAD_UP',
      'remote.send_command remote.family_room_shield DPAD_CENTER',
      'remote.send_command remote.family_room_shield MENU',
      'remote.send_command remote.harmony_hub Mute Denon AV Receiver',
      'remote.send_command remote.harmony_hub VolumeUp Denon AV Receiver',
      'remote.send_command remote.harmony_hub VolumeDown Denon AV Receiver',
      'media_player.media_pause media_player.android_tv_192_168_1_126',
      'media_player.media_next_track media_player.android_tv_192_168_1_126',
      'remote.turn_on remote.family_room_shield https://www.youtube.com',
      'androidtv.adb_command media_player.android_tv_192_168_1_126 am start -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -n com.nostalgiatv/.MainActivity',
      'androidtv.adb_command media_player.android_tv_192_168_1_126 am start -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -n com.tiviglass.iptv/.MainActivity',
      'remote.turn_off remote.harmony_hub',
      'remote.turn_on remote.harmony_hub SHIELD TV',
    ]);
    // a second slow tap right away is taken once
    const n1 = s.mock.calls.length;
    await Promise.all([ctl(s, 'family_room', 'play_pause'), ctl(s, 'family_room', 'play_pause')]);
    assert.equal(s.mock.calls.length - n1, 1);
  } finally { await s.close(); }
});

test('/api/tvs/control: other rooms use their own TV or the Plex client, and show only what they have', async () => {
  const s = await stack();
  try {
    // the Master Bedroom TV is playing on Plex: Plex play/pause and steps; its Home Assistant TV is the Chromecast with a D-pad
    let r = await req(s.port, 'GET', '/api/tvs/control?room=master_bedroom');
    assert.equal(r.status, 200);
    assert.equal(r.json.kind, 'plex');
    assert.equal(r.json.card.app, 'Plex');
    assert.equal(r.json.caps.seek, true);
    assert.equal(r.json.caps.apps.length, 3, 'the same three tiles in every room');
    assert.ok(r.json.caps.ok.includes('app:youtube') && !r.json.caps.ok.includes('app:livetv'), 'its Chromecast has the YouTube link, no ADB entry');
    r = await ctl(s, 'master_bedroom', 'play_pause');
    assert.equal(r.status, 200);
    await ctl(s, 'master_bedroom', 'seek_fwd');
    assert.deepEqual(s.plex.state.player.map((p) => [p.cmd, p.target, p.type]), [['pause', SMART, 'video'], ['stepForward', SMART, 'video']]);
    assert.equal((await ctl(s, 'master_bedroom', 'next')).status, 400, 'Plex has no next');
    assert.equal((await ctl(s, 'master_bedroom', 'app', 'livetv')).status, 400, 'no ADB entry on that Chromecast');
    // the Office TV: pause, turn on and off only
    r = await req(s.port, 'GET', '/api/tvs/control?room=office');
    assert.equal(r.json.kind, 'ha');
    assert.equal(r.json.caps.vol, '');
    assert.equal(r.json.caps.dpad, false);
    assert.equal((await ctl(s, 'office', 'vol_up')).status, 400);
    assert.equal((await ctl(s, 'office', 'up')).status, 400);
    const n = s.mock.calls.length;
    assert.equal((await ctl(s, 'office', 'power', 'on')).status, 200);
    assert.deepEqual(s.mock.calls.slice(n).map((c) => `${c.domain}.${c.service} ${c.data.entity_id}`), ['media_player.turn_on media_player.office_tv']);
  } finally { await s.close(); }
});

test('/api/tvs/control: nothing else gets through', async () => {
  const s = await stack();
  try {
    const n = s.mock.calls.length;
    const bad = [
      { room: 'family_room', action: 'remote.send_command', value: 'x' },
      { room: 'family_room', action: 'send_command', command: 'PowerOff' },
      { room: 'family_room', action: 'up; rm', value: 1 },
      { room: 'family_room', action: 'app', value: 'com.evil.app' },
      { room: 'family_room', action: 'app', value: { a: 1 } },
      { room: 'family_room', action: 'vol_set', value: 'loud' },
      { room: '../etc', action: 'up' },
      { room: 'nowhere', action: 'up' },
      { room: 'family_room' },
      { action: 'up' },
      { room: 'family_room', action: 'power', value: 'x'.repeat(40) },
    ];
    for (const b of bad) {
      const r = await req(s.port, 'POST', '/api/tvs/control', b);
      assert.ok(r.status === 400 || r.status === 404, JSON.stringify(b));
    }
    assert.equal(s.mock.calls.length, n, 'no call reached Home Assistant');
    assert.equal(s.plex.state.player, undefined);
    // wrong origin, GET with bad room, junk body
    let r = await req(s.port, 'POST', '/api/tvs/control', { room: 'family_room', action: 'ok' }, { Origin: 'http://evil.example' });
    assert.equal(r.status, 403);
    r = await req(s.port, 'GET', '/api/tvs/control?room=' + encodeURIComponent('x y'));
    assert.equal(r.status, 400);
    r = await req(s.port, 'GET', '/api/tvs/control?room=nowhere');
    assert.equal(r.status, 404);
    // the general service whitelist still has no remote and no volume steps
    r = await req(s.port, 'POST', '/api/service', { domain: 'remote', service: 'send_command', entity_id: 'remote.harmony_hub', data: { command: 'x' } });
    assert.ok(r.status >= 400);
    r = await req(s.port, 'POST', '/api/service', { domain: 'media_player', service: 'volume_up', entity_id: 'media_player.denon_avr_s760h' });
    assert.ok(r.status >= 400);
    assert.equal(s.mock.calls.length, n);
  } finally { await s.close(); }
});

test('Plex player commands: four of them, to the client the session named, and nothing from outside', async () => {
  const { createPlexLib } = require('../lib/plex-lib');
  const srv = await startMockPlex({ sessions: [] });
  const lib = createPlexLib({ url: srv.url, token: srv.token });
  try {
    assert.equal(await lib.control('client-1', 'pause'), true);
    assert.equal(await lib.control('client-1', 'stepBack'), true);
    assert.equal(await lib.control('client-1', 'stop'), false);
    assert.equal(await lib.control('client 1/../x', 'pause'), false);
    assert.equal(await lib.control('', 'play'), false);
    assert.deepEqual(srv.state.player.map((p) => [p.cmd, p.target]), [['pause', 'client-1'], ['stepBack', 'client-1']]);
  } finally { lib.close && lib.close(); await srv.close(); }
});

test("the remote's stylesheet follows the UI rules (no filter, small shadows, only transform and opacity move, every :active has its data-pr twin)", () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');
  const block = css.slice(css.indexOf("/* TV's remote (v2.9.107)"));
  assert.ok(block.length > 500);
  assert.doesNotMatch(block, /backdrop-filter|(^|[^-\w])filter\s*:|will-change|transition|animation/);
  for (const m of block.matchAll(/box-shadow\s*:\s*([^;}]+)/g)) for (const layer of m[1].split(/,(?![^(]*\))/)) {
    const nums = (layer.match(/-?\d+(\.\d+)?px/g) || []).map((n) => parseFloat(n));
    if (nums.length >= 3 && !/inset/.test(layer)) assert.ok(nums[2] <= 24, `blur in ${layer}`);
  }
  for (const m of block.matchAll(/([^{}]+?):active\b([^{]*)\{/g)) {
    const sel = (m[1] + ':active' + m[2]).split(',').pop().trim().replace(/:active/, '[data-pr]');
    assert.ok(block.includes(sel.replace(/:not\([^)]*\)/, '')), `${sel} is written too`);
  }
});

// ---- a TV that reports no title (the IPTV app): its picture is a 4K capture of the screen ----
const zlib = require('zlib');
function bigPng(w, h, seed) { // an RGBA PNG of noise: larger than the 6 MB limit once it is 4K, as a busy frame is
  const raw = Buffer.alloc((w * 4 + 1) * h);
  let x = seed;
  for (let y = 0; y < h; y += 1) for (let i = 0; i < w * 4; i += 1) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; raw[y * (w * 4 + 1) + 1 + i] = (x >>> 16) & 0xff; }
  const crc = (b) => { let c = ~0; for (const v of b) { c ^= v; for (let k = 0; k < 8; k += 1) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const chunk = (t, d) => { const o = Buffer.alloc(12 + d.length); o.writeUInt32BE(d.length, 0); o.write(t, 4, 'latin1'); d.copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + d.length)), 8 + d.length); return o; };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}
const pngSize = (b) => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20) });
const rawGet = (port, p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], cache: res.headers['cache-control'], body: Buffer.concat(c) })); }).on('error', reject);
});

test("a TV's screen capture bigger than the picture limit is shrunk, kept per capture, and a new capture is never answered with the old one", async () => {
  let frame = bigPng(1920, 1100, 1); // ~8 MB: over the 6 MB limit
  assert.ok(frame.length > 6 * 1024 * 1024, `fixture is ${frame.length} bytes`);
  const s = await stack({ screen: true, pngFrames: { '*': () => frame } });
  try {
    const first = (await req(s.port, 'GET', '/api/tvs')).json.rooms.find((r) => r.room === 'family_room');
    const ID = first.art.match(/\/api\/media\/([a-z0-9_.]+)\?/)[1];
    // this entity reports no title and an ADB shape (hdmi_input, adb_response), as the real one does
    s.mock.setState(ID, { attributes: { app_id: 'com.tiviglass.iptv', entity_picture_local: null, hdmi_input: null, adb_response: null, entity_picture: `/api/media_player_proxy/${ID}?token=t&cache=aaaa1111` } });
    let room = first;
    for (let i = 0; i < 60 && room.art === first.art; i += 1) { await sleep(50); room = (await req(s.port, 'GET', '/api/tvs')).json.rooms.find((r) => r.room === 'family_room'); }
    assert.equal(room.state, 'playing');
    assert.match(room.art, /^\/api\/media\/media_player\.android_tv_[0-9_]+\?v=[0-9a-f]{8}$/);
    const a = await rawGet(s.port, room.art);
    assert.equal(a.status, 200);
    assert.equal(a.type, 'image/png');
    assert.ok(a.body.length < 700 * 1024, `a card-sized picture, not ${a.body.length} bytes`);
    assert.deepEqual(pngSize(a.body), { w: 640, h: 367 });
    const again = await rawGet(s.port, room.art);
    assert.ok(again.body.equals(a.body), 'the same capture is answered from the kept copy');
    // a new capture (a channel change): HA gives the picture a new key, and the answer is the new frame
    frame = bigPng(1920, 1100, 2);
    s.mock.setState(ID, { attributes: { entity_picture: `/api/media_player_proxy/${ID}?token=t&cache=bbbb2222` } });
    let art2 = room.art;
    for (let i = 0; i < 60 && art2 === room.art; i += 1) { await sleep(50); art2 = (await req(s.port, 'GET', '/api/tvs')).json.rooms.find((r) => r.room === 'family_room').art; }
    assert.notEqual(art2, room.art, 'a new capture is a new picture address');
    const b = await rawGet(s.port, art2);
    assert.equal(b.status, 200);
    assert.ok(!b.body.equals(a.body), 'the new capture is not the old frame');
    // the HA picture failing keeps the last good frame (kept on disk too) instead of a black screen
    frame = Buffer.from('not a png');
    s.mock.setState(ID, { attributes: { entity_picture: `/api/media_player_proxy/${ID}?token=t&cache=cccc3333` } });
    let art3 = art2;
    for (let i = 0; i < 60 && art3 === art2; i += 1) { await sleep(50); art3 = (await req(s.port, 'GET', '/api/tvs')).json.rooms.find((r) => r.room === 'family_room').art; }
    const c = await rawGet(s.port, art3);
    assert.equal(c.status, 200);
    assert.ok(c.body.equals(b.body), 'the last good frame');
  } finally { await s.close(); }
});

test('the pictures of other players are untouched: no capture handling for a player that has a title', async () => {
  const s = await stack();
  try {
    const room = (await req(s.port, 'GET', '/api/tvs')).json.rooms.find((r) => r.room === 'family_room');
    if (room.art) { const r = await rawGet(s.port, room.art); assert.ok([200, 404, 502].includes(r.status)); }
  } finally { await s.close(); }
});

test('the Foyer SHIELD gets the D-pad of its Android TV Remote entry, though the ADB entry it is shown by has none', () => {
  const st = (m) => (id) => m[id];
  const states = {
    'media_player.shield': S('playing', { supported_features: 153529, app_name: 'VLC' }),
    'media_player.android_tv_192_168_1_220': S('playing', { supported_features: 153529, hdmi_input: 'HDMI1' }),
    'media_player.christmas_shield': S('on', { supported_features: 153529 }),
    'remote.android_tv_192_168_1_220': S('unknown', {}),
    'remote.christmas_shield': S('on', { current_activity: 'org.videolan.vlc' }),
  };
  const roster = ['media_player.shield', 'media_player.android_tv_192_168_1_220', 'media_player.christmas_shield'].map((id) => ({ id, source: 'Home Assistant', state: states[id].state === 'playing' ? 'playing' : '' }));
  const p = TVC.profile('foyer', roster, st(states));
  assert.equal(p.caps.dpad, true);
  assert.equal(p.ctl.remote, 'remote.christmas_shield');
  const up = TVC.plan(p, 'up');
  assert.deepEqual(up.calls[0], { domain: 'remote', service: 'send_command', data: { entity_id: 'remote.christmas_shield', command: 'DPAD_UP', num_repeats: 1 } });
  assert.equal(TVC.guard(p, up.calls[0]), true);
  assert.equal(TVC.guard(p, { domain: 'remote', service: 'send_command', data: { entity_id: 'remote.family_room_shield', command: 'DPAD_UP', num_repeats: 1 } }), false, 'not the Family Room SHIELD');
  // apps: the link through its Android TV remote, the `am start` through its ADB entry (the same fixed commands as the Family Room)
  assert.deepEqual(TVC.plan(p, 'app', 'youtube').calls[0], { domain: 'remote', service: 'turn_on', data: { entity_id: 'remote.christmas_shield', activity: 'https://www.youtube.com' } });
  const lt = TVC.plan(p, 'app', 'livetv').calls[0];
  assert.deepEqual([lt.domain, lt.service, lt.data.entity_id], ['androidtv', 'adb_command', 'media_player.android_tv_192_168_1_220']);
  assert.equal(TVC.guard(p, lt), true);
  assert.equal(TVC.guard(p, TVC.plan(p, 'app', 'youtube').calls[0]), true);
  assert.equal(TVC.guard(p, { ...lt, data: { entity_id: 'media_player.android_tv_192_168_1_126', command: lt.data.command } }), false, 'not the Family Room SHIELD');
  assert.equal(TVC.guard(p, { ...lt, data: { entity_id: lt.data.entity_id, command: 'am start -n com.evil/.Main' } }), false);
  assert.equal(TVC.plan(p, 'app', 'nope'), null);
  assert.ok(TVC.okActions(p).includes('back') && TVC.okActions(p).includes('app:nostalgia'));
});

test('a Cast-only TV (the Living Room) draws the same remote and sends the closest thing each button can do', () => {
  const st = (m) => (id) => m[id];
  const states = { 'media_player.living_room_tv_2': S('playing', { supported_features: 152511, volume_level: 0.3, is_volume_muted: false, app_name: 'Plezy' }), 'media_player.living_room_tv': S('unavailable', { supported_features: 131968 }) };
  const roster = ['media_player.living_room_tv', 'media_player.living_room_tv_2'].map((id) => ({ id, source: 'Home Assistant', state: states[id].state === 'playing' ? 'playing' : 'unavailable' }));
  const p = TVC.profile('living_room', roster, st(states));
  assert.equal(p.ctl.ha, 'media_player.living_room_tv_2');
  assert.equal(p.caps.dpad, false);
  const one = (a, v) => { const r = TVC.plan(p, a, v); return r && r.calls.map((c) => `${c.domain}.${c.service}`).join(); };
  assert.equal(one('power', 'off'), 'media_player.turn_off');
  assert.equal(one('up'), 'media_player.volume_set', 'up is volume up');
  assert.equal(one('down'), 'media_player.volume_set');
  assert.equal(one('left'), 'media_player.media_previous_track');
  assert.equal(one('right'), 'media_player.media_next_track');
  assert.equal(one('ok'), 'media_player.media_pause');
  assert.equal(one('mute'), 'media_player.volume_mute');
  for (const a of ['back', 'home', 'menu']) assert.equal(TVC.plan(p, a), null, `${a} has nothing to send on a Cast TV`);
  assert.equal(TVC.plan(p, 'app', 'youtube'), null);
  assert.deepEqual(TVC.okActions(p).sort(), ['down', 'left', 'mute', 'next', 'ok', 'play_pause', 'power', 'prev', 'right', 'up', 'vol_down', 'vol_up'].sort());
  for (const a of ['up', 'left', 'ok']) assert.equal(TVC.guard(p, TVC.plan(p, a).calls[0]), true, a);
});

test('the Living Room TCL with its Android TV Remote entries: power, D-pad, keys, volume and the YouTube link go through them', () => {
  const st = (m) => (id) => m[id];
  const states = {
    'media_player.living_room_tv': S('unavailable', { supported_features: 131968 }),
    'media_player.living_room_tv_2': S('playing', { supported_features: 152511, volume_level: 0.3, app_name: 'Plezy' }),
    'media_player.living_room_tv_3': S('on', { supported_features: 153529, volume_level: 0.05, is_volume_muted: false, app_name: 'com.gathin.tvhome' }),
    'remote.living_room_tv': S('on', { current_activity: 'com.gathin.tvhome' }),
  };
  const roster = Object.keys(states).map((id) => ({ id, source: 'Home Assistant', state: states[id].state === 'playing' ? 'playing' : states[id].state === 'unavailable' ? 'unavailable' : '' }));
  const p = TVC.profile('living_room', roster, st(states));
  assert.equal(p.caps.dpad, true);
  assert.equal(p.ctl.remote, 'remote.living_room_tv', 'the remote is not named after the media player');
  assert.equal(p.ctl.ha, 'media_player.living_room_tv_3');
  assert.equal(p.ctl.transport, 'media_player.living_room_tv_2', 'play/pause goes to the entry that is playing');
  const first = (a, v) => TVC.plan(p, a, v).calls[0];
  assert.deepEqual(first('up'), { domain: 'remote', service: 'send_command', data: { entity_id: 'remote.living_room_tv', command: 'DPAD_UP', num_repeats: 1 } });
  for (const [a, k] of [['ok', 'DPAD_CENTER'], ['back', 'BACK'], ['home', 'HOME'], ['menu', 'MENU'], ['mute', 'VOLUME_MUTE']]) assert.equal(first(a).data.command, k, a);
  assert.equal(first('vol_up').data.command, 'VOLUME_UP');
  assert.equal(first('vol_down', 3).data.num_repeats, 3);
  assert.deepEqual(first('power', 'off'), { domain: 'media_player', service: 'turn_off', data: { entity_id: 'media_player.living_room_tv_3' } });
  assert.deepEqual(first('app', 'youtube'), { domain: 'remote', service: 'turn_on', data: { entity_id: 'remote.living_room_tv', activity: 'https://www.youtube.com' } });
  assert.equal(TVC.plan(p, 'app', 'livetv'), null, 'no ADB entry for it');
  assert.equal(TVC.plan(p, 'app', 'nostalgia'), null);
  for (const a of ['up', 'ok', 'back', 'vol_up', 'mute', 'power']) assert.equal(TVC.guard(p, first(a)), true, a);
  assert.equal(TVC.guard(p, first('app', 'youtube')), true);
  assert.equal(TVC.guard(p, { domain: 'remote', service: 'send_command', data: { entity_id: 'remote.living_room_tv', command: 'POWER' } }), false, 'only the fixed keys');
  assert.equal(TVC.guard(p, { domain: 'remote', service: 'send_command', data: { entity_id: 'remote.family_room_shield', command: 'BACK' } }), false);
  assert.deepEqual(TVC.okActions(p).filter((a) => a.startsWith('app:')), ['app:youtube']);
  assert.ok(['up', 'down', 'left', 'right', 'ok', 'back', 'home', 'menu', 'vol_up', 'vol_down', 'mute', 'power'].every((a) => TVC.okActions(p).includes(a)));
  // the TV off: its remote is down, the Cast entries are unavailable; power still goes to the Android TV Remote entry that can wake it
  const off = { ...states, 'media_player.living_room_tv_2': S('unavailable', { supported_features: 152511 }), 'media_player.living_room_tv_3': S('off', { supported_features: 153529 }), 'remote.living_room_tv': S('off', {}) };
  const po = TVC.profile('living_room', Object.keys(off).map((id) => ({ id, source: 'Home Assistant', state: off[id].state === 'unavailable' ? 'unavailable' : '' })), st(off));
  assert.equal(po.caps.dpad, false);
  assert.deepEqual(TVC.plan(po, 'power', 'on').calls[0], { domain: 'media_player', service: 'turn_on', data: { entity_id: 'media_player.living_room_tv_3' } });
  assert.ok(!TVC.plan(po, 'up') || TVC.plan(po, 'up').calls.every((c) => c.domain !== 'remote'), 'no remote key while its remote is down');
});

test('Master Bedroom with a Plex client playing: the standard remote works through remote.chromecast, apps through the ADB entry', () => {
  const states = {
    'media_player.chromecast': S('on', { supported_features: 153529, volume_level: 0.03, app_name: 'com.google.android.apps.tv.dreamx' }),
    'media_player.android_tv_192_168_1_168': S('idle', { supported_features: 23997, volume_level: 0.03 }),
    'remote.chromecast': S('on', { current_activity: 'com.google.android.apps.tv.dreamx' }),
    'remote.android_tv_192_168_1_168': S('unknown', {}),
  };
  const roster = [
    { id: 'plex:smart_tv', source: 'Plex', state: 'playing', def: 'Smart TV' },
    { id: 'media_player.android_tv_192_168_1_168', source: 'Home Assistant', state: '' },
    { id: 'media_player.chromecast', source: 'Home Assistant', state: '' },
  ];
  const p = TVC.profile('master_bedroom', roster, (id) => states[id]);
  assert.equal(p.caps.dpad, true);
  assert.equal(p.ctl.remote, 'remote.chromecast');
  assert.equal(p.ctl.ha, 'media_player.chromecast');
  assert.equal(p.ctl.adb, 'media_player.android_tv_192_168_1_168');
  assert.deepEqual(TVC.plan(p, 'back').calls[0], { domain: 'remote', service: 'send_command', data: { entity_id: 'remote.chromecast', command: 'BACK', num_repeats: 1 } });
  assert.equal(TVC.plan(p, 'vol_up').calls[0].data.command, 'VOLUME_UP');
  assert.ok(TVC.okActions(p).includes('home') && TVC.okActions(p).includes('app:youtube'));
});
