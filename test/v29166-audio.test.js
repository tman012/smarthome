'use strict';
// v2.9.166: a rate-limited Spotify Web API must never fall through to the generic Alexa wake
// ("play Spotify on <room>" / "play Spotify everywhere"), which starts a random song and cannot be
// corrected when Home Assistant's Spotify entity is missing or down. The named spoken command may
// still be tried; if it does not start the item, the start fails immediately with 429. When the Web
// API is healthy and the Echo is only asleep (not yet in the device list), wake-then-transfer is unchanged.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAudio, ROOMS, CONNECT, DENON, DENON_SOURCE, spokenTarget, wakeCommand } = require('../lib/audio');
const { SPOTIFY } = require('../lib/spotify');

const BASEMENT = ROOMS.find((r) => r.id === 'basement');
const KITCHEN = ROOMS.find((r) => r.id === 'kitchen');
const ALBUM = 'spotify:album:5Hh1yQmYzH0KJXe6ZAcnBj';
const ALL = 4 | 1 | 16 | 32 | 512 | 2048 | 16384 | 131072;
const SRC_LIST = ['AUX1', 'CBL/SAT', 'Game', 'HEOS Music', 'Media Player', 'TV Audio'];
const TITLE = 'The Time Life Treasury of Christmas - Volumes 1 and 2 (1987)';
const idle = (r) => ({ state: 'idle', attributes: { supported_features: 5644, friendly_name: r.name } });
const RATE = () => Object.assign(new Error('rate limited'), { status: 429, code: 'rate_limited' });

function make({
  listErr = null, devices = null, wakeShows = false, echoStarts = false,
  spotify = 'missing', cooling = false, ready = true, audioOptions = {},
  itemTitle = TITLE, cur = null,
} = {}) {
  let woke = false;
  let cool = !!cooling;
  const all = devices || ROOMS.map((r) => ({ id: `dev${r.id.replace(/_/g, '')}ab`, name: CONNECT[r.entity], active: false }));
  const states = new Map();
  for (const r of ROOMS) states.set(r.entity, idle(r));
  states.set(DENON, { state: 'on', attributes: { source_list: SRC_LIST, source: DENON_SOURCE, supported_features: 69004 } });
  if (spotify === 'unavailable') states.set(SPOTIFY, { state: 'unavailable', attributes: { friendly_name: 'Bosley Spotify', supported_features: 0 } });
  if (spotify === 'alive') states.set(SPOTIFY, { state: 'paused', attributes: { friendly_name: 'Bosley Spotify', supported_features: ALL, source_list: all.map((d) => d.name) } });
  const calls = []; const lines = []; const web = { devices: 0, plays: [], transfers: [] };
  let last = null;
  const ha = {
    states, calls, redact: (x) => String(x),
    registries: { entities: ROOMS.map((r) => ({ entity_id: r.entity, device_id: `dev-${r.id}` })) },
    async command() { throw new Error('nope'); },
    async callService(domain, service, payload) {
      calls.push({ domain, service, payload });
      if (domain === 'alexa_devices') {
        woke = true;
        const r = ROOMS.find((x) => `dev-${x.id}` === payload.device_id);
        if (echoStarts && r) {
          states.set(r.entity, { state: 'playing', attributes: { supported_features: 5644, friendly_name: r.name, media_title: itemTitle } });
        }
      }
    },
  };
  const webPlayer = {
    playerReady: () => ready,
    coolingDown: () => cool,
    async devices() {
      web.devices += 1;
      if (listErr) { cool = true; throw listErr; }
      return wakeShows && !woke ? [] : all;
    },
    async current() {
      if (cur) return typeof cur === 'function' ? cur(last) : cur;
      if (!last) return null;
      const w = last.what;
      return { playing: true, uri: (w && (w.offsetUri || (w.uris && w.uris[0]))) || ALBUM, title: 'x', context: (w && w.contextUri) || ALBUM, albumUri: ALBUM };
    },
    async play(id, what) {
      web.plays.push({ id, what });
      last = { id, what };
      const d = all.find((x) => x.id === id);
      if (spotify !== 'missing') {
        const cur = states.get(SPOTIFY) || { state: 'idle', attributes: {} };
        states.set(SPOTIFY, { state: 'playing', attributes: { ...cur.attributes, supported_features: ALL, source: d && d.name } });
      }
      const r = ROOMS.find((x) => CONNECT[x.entity] === (d && d.name));
      if (r) states.set(r.entity, { state: 'playing', attributes: { supported_features: 5644, friendly_name: r.name, media_title: itemTitle } });
    },
    async transfer(id, startPlaying) { web.transfers.push({ id, startPlaying }); },
  };
  const log = { log: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) };
  const audio = createAudio({
    ha, log, retries: 2, retryMs: 1, windowMs: 400, webVerifyMs: 80, textVerifyMs: 80,
    verifyMs: 40, receiverMs: 40, deviceWaitMs: 60, identityMs: 40, webPlayer, ...audioOptions,
  });
  const item = (kind, id, extra = {}) => audio.spotify.adopt([{ kind, title: 'x', items: [{ id, type: `spotify://${kind}`, title: itemTitle, sub: '', thumb: '', kind, ...extra }] }])[0].items[0].key;
  return { ha, audio, states, calls, lines, web, item, devices: all };
}
const play = (t, key, room) => t.audio.handle({ action: 'spotify_play', item: key, room });
const alexa = (t) => t.calls.filter((c) => c.domain === 'alexa_devices').map((c) => c.payload.text_command);
const genericWake = (t) => alexa(t).filter((c) => c === 'play Spotify everywhere' || /^play Spotify on /.test(c));

for (const entity of ['missing', 'unavailable']) {
  test(`429 from devices, HA Spotify entity ${entity}: no generic wake, no wake_wait, clean 429 if the spoken command does not start playback`, async () => {
    const t = make({ listErr: RATE(), spotify: entity, audioOptions: { deviceWaitMs: 40 } });
    const t0 = Date.now();
    const r = await play(t, t.item('album', ALBUM), 'kitchen');
    assert.ok(Date.now() - t0 < 1500, `hung ${Date.now() - t0}ms`);
    assert.deepEqual([r.ok, r.status, r.error], [false, 429, 'Spotify rate limited — try again later']);
    assert.deepEqual(genericWake(t), [], `generic wake was sent: ${alexa(t).join(' | ')}`);
    assert.deepEqual(alexa(t), [spokenTarget({ title: TITLE, kind: 'album' }, KITCHEN, null)], 'the named command is still tried once');
    assert.doesNotMatch(t.lines.join('\n'), /step=wake_wait/);
    assert.match(t.lines.join('\n'), /step=web_devices [^\n]*result=error status=429/);
    assert.match(t.lines.join('\n'), /step=speak_wait/);
    assert.equal(t.web.plays.length, 0);
    assert.equal(t.calls.some((c) => c.service === 'update_entity' || (c.payload && c.payload.entity_id === SPOTIFY)), false);
  });
}

test('429, no spoken command (empty title): fails 429 immediately with no Alexa text at all', async () => {
  const t = make({ listErr: RATE(), spotify: 'missing', itemTitle: '!!!' });
  const t0 = Date.now();
  const r = await play(t, t.item('album', ALBUM), 'kitchen');
  assert.ok(Date.now() - t0 < 800, `hung ${Date.now() - t0}ms`);
  assert.deepEqual([r.ok, r.status, r.error], [false, 429, 'Spotify rate limited — try again later']);
  assert.deepEqual(alexa(t), []);
  assert.doesNotMatch(t.lines.join('\n'), /step=wake_wait|step=speak_wait/);
});

test('already cooling down and the HA entity is missing: 429 at once, no devices call, no Alexa', async () => {
  const t = make({ cooling: true, ready: true, spotify: 'missing' });
  const r = await play(t, t.item('album', ALBUM), 'kitchen');
  assert.deepEqual([r.ok, r.status, r.error], [false, 429, 'Spotify rate limited — try again later']);
  assert.equal(t.web.devices, 0);
  assert.deepEqual(alexa(t), []);
});

test('429 on Everywhere: never sends "play Spotify everywhere"', async () => {
  const t = make({ listErr: RATE(), spotify: 'missing', audioOptions: { deviceWaitMs: 40 } });
  const r = await play(t, t.item('album', ALBUM), 'everywhere');
  assert.deepEqual([r.ok, r.status], [false, 429]);
  assert.equal(alexa(t).includes('play Spotify everywhere'), false, alexa(t).join(' | '));
  assert.doesNotMatch(t.lines.join('\n'), /step=wake_wait/);
  assert.ok(alexa(t).every((c) => c !== wakeCommand(null, null)));
});

test('healthy Web API, sleeping Echo not yet in the device list: the spoken command wakes it, then the exact album is transferred', async () => {
  const t = make({ wakeShows: true, spotify: 'missing' });
  const r = await play(t, t.item('album', ALBUM), 'basement');
  assert.deepEqual(r, { ok: true, playing: true });
  assert.deepEqual(alexa(t), [spokenTarget({ title: TITLE, kind: 'album' }, BASEMENT, null)]);
  assert.deepEqual(genericWake(t), []);
  assert.equal(t.web.plays.length, 1);
  assert.deepEqual(t.web.plays[0].what, { contextUri: ALBUM });
  const j = t.lines.join('\n');
  assert.match(j, /step=web_devices [^\n]*listed=0 found=no/);
  assert.match(j, /step=speak_wait [^\n]*found=device/);
  assert.doesNotMatch(j, /step=wake_wait/);
});

test('healthy Web API but the spoken command does not surface the device: the generic wake still runs, then the transfer', async () => {
  const custom = makeSleepThenWake();
  const r = await play(custom, custom.item('album', ALBUM), 'basement');
  assert.deepEqual(r, { ok: true, playing: true });
  assert.deepEqual(genericWake(custom), ['play Spotify on Basement Echo Dot']);
  assert.ok(alexa(custom)[0].startsWith('play The Time Life'));
  assert.equal(custom.web.plays.length, 1);
  assert.match(custom.lines.join('\n'), /step=wake_wait [^\n]*found=device/);
});

function makeSleepThenWake() {
  const all = ROOMS.map((r) => ({ id: `dev${r.id.replace(/_/g, '')}ab`, name: CONNECT[r.entity], active: false }));
  const states = new Map();
  for (const r of ROOMS) states.set(r.entity, idle(r));
  states.set(DENON, { state: 'on', attributes: { source_list: SRC_LIST, source: DENON_SOURCE, supported_features: 69004 } });
  const calls = []; const lines = []; const web = { devices: 0, plays: [], transfers: [] };
  let kicks = 0;
  let last = null;
  const ha = {
    states, calls, redact: (x) => String(x),
    registries: { entities: ROOMS.map((r) => ({ entity_id: r.entity, device_id: `dev-${r.id}` })) },
    async command() { throw new Error('nope'); },
    async callService(domain, service, payload) {
      calls.push({ domain, service, payload });
      if (domain === 'alexa_devices' && /^play Spotify on /.test(payload.text_command)) kicks += 1;
    },
  };
  const webPlayer = {
    playerReady: () => true,
    coolingDown: () => false,
    async devices() { web.devices += 1; return kicks ? all : []; },
    async current() {
      if (!last) return null;
      return { playing: true, uri: ALBUM, title: 'x', context: last.what.contextUri, albumUri: ALBUM };
    },
    async play(id, what) {
      web.plays.push({ id, what });
      last = { id, what };
      const d = all.find((x) => x.id === id);
      const r = ROOMS.find((x) => CONNECT[x.entity] === (d && d.name));
      if (r) states.set(r.entity, { state: 'playing', attributes: { supported_features: 5644, friendly_name: r.name, media_title: TITLE } });
    },
    async transfer(id, startPlaying) { web.transfers.push({ id, startPlaying }); },
  };
  const log = { log: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) };
  const audio = createAudio({ ha, log, retries: 2, retryMs: 1, windowMs: 400, webVerifyMs: 80, textVerifyMs: 80, verifyMs: 40, receiverMs: 40, deviceWaitMs: 50, identityMs: 40, webPlayer });
  const item = (kind, id, extra = {}) => audio.spotify.adopt([{ kind, title: 'x', items: [{ id, type: `spotify://${kind}`, title: TITLE, sub: '', thumb: '', kind, ...extra }] }])[0].items[0].key;
  return { ha, audio, states, calls, lines, web, item };
}

test('429, but the named spoken command itself starts the exact item: that start is accepted, still no generic wake', async () => {
  const t = make({ listErr: RATE(), spotify: 'missing', echoStarts: true, audioOptions: { deviceWaitMs: 80 } });
  const r = await play(t, t.item('album', ALBUM), 'kitchen');
  assert.deepEqual(r, { ok: true, playing: true });
  assert.deepEqual(genericWake(t), []);
  assert.deepEqual(alexa(t), [spokenTarget({ title: TITLE, kind: 'album' }, KITCHEN, null)]);
  assert.equal(t.web.plays.length, 0);
  assert.doesNotMatch(t.lines.join('\n'), /step=wake_wait/);
});
