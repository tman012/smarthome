'use strict';
// Starting a room through the Spotify Web API Connect path (devices, then one PUT play), the Alexa text fallback that must fail
// fast, the spoken title, and the receiver check. Mock Home Assistant state and a stub Web API player only; nothing real.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAudio, ROOMS, CONNECT, DENON, DENON_SOURCE, cleanTitle, spokenTarget } = require('../lib/audio');
const { SPOTIFY } = require('../lib/spotify');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startStack, waitFor } = require('./helpers');
const { startMockSpotify, MOCK_DEVICES, spotifyId } = require('../lib/mock-spotify');
const { makeStateFixtures, withLiveShape, withSpotify } = require('../lib/state-fixture');

const FAMILY = ROOMS.find((r) => r.id === 'family_room');
const BASEMENT = ROOMS.find((r) => r.id === 'basement');
const SRC_LIST = ['AUX1', 'CBL/SAT', 'Game', 'HEOS Music', 'Media Player', 'TV Audio'];
const ALBUM = 'spotify:album:5Hh1yQmYzH0KJXe6ZAcnBj';
const PLAYLIST = 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M';
const TRACK = 'spotify:track:11dFghVXANMlKmJXsNCbNl';
const ALL = 4 | 1 | 16 | 32 | 512 | 2048 | 16384 | 131072;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const idle = (r) => ({ state: 'idle', attributes: { supported_features: 5644, friendly_name: r.name } });

// idleSpotify: the entity has no Connect session (no PLAY_MEDIA bit), like the live system before the Echo wakes.
function make({ idleSpotify = true, devices = ROOMS.map((r) => ({ id: `dev${r.id.replace(/_/g, '')}ab`, name: CONNECT[r.entity], active: false })), playErr = null, transferErr = null, listErr = null, onPlay, denon = { state: 'on', source: DENON_SOURCE }, denonFollows = true, echoStarts = false, audioOptions = {}, ready = true, wakeShows = false, cur, webList = null, sourceList = null, haPlays = true, wakeAdds = null, spotifyAttrs = {}, spotifyState = null, fresh = null, selectAttaches = true, playMediaErr = null, wakeSession = null } = {}) {
  let woke = false;
  let alexaWoke = false;
  const all = webList || devices;
  let last = null;
  const states = new Map();
  for (const r of ROOMS) states.set(r.entity, idle(r));
  states.set(SPOTIFY, { state: spotifyState || (idleSpotify ? 'idle' : 'paused'), attributes: { supported_features: idleSpotify ? 0 : ALL, ...(idleSpotify ? {} : { source_list: sourceList || devices.map((d) => d.name) }), friendly_name: 'Bosley Spotify', ...spotifyAttrs } });
  if (denon) states.set(DENON, { state: denon.state, attributes: { source_list: SRC_LIST, ...(denon.source ? { source: denon.source } : {}), supported_features: 69004 } });
  const calls = []; const lines = []; const web = { devices: 0, plays: [], transfers: [] };
  const ha = {
    states, calls, redact: (x) => String(x),
    registries: { entities: ROOMS.map((r) => ({ entity_id: r.entity, device_id: `dev-${r.id}` })) },
    async command() { throw new Error('nope'); },
    async refreshState(id) {
      const c = states.get(id);
      if (fresh && c && (!fresh.afterWake || woke)) states.set(id, { state: fresh.state || c.state, attributes: { ...c.attributes, ...fresh.attributes } });
      return states.get(id) || null;
    },
    async callService(domain, service, payload) {
      calls.push({ domain, service, payload });
      if (payload.entity_id === DENON && service === 'select_source' && denonFollows) { const c = states.get(DENON); states.set(DENON, { state: c.state, attributes: { ...c.attributes, source: payload.source } }); }
      if (domain === 'alexa_devices') { woke = true; alexaWoke = true; }
      if (service === 'select_source') woke = true;
      if (domain === 'alexa_devices' && wakeAdds) { const c = states.get(SPOTIFY); states.set(SPOTIFY, { state: c.state === 'idle' ? 'paused' : c.state, attributes: { ...c.attributes, supported_features: ALL, source_list: [...(c.attributes.source_list || []), wakeAdds] } }); }
      if (domain === 'alexa_devices' && wakeSession) { const c = states.get(SPOTIFY); states.set(SPOTIFY, { state: c.state === 'idle' ? 'paused' : c.state, attributes: { ...c.attributes, supported_features: ALL, source_list: c.attributes.source_list || sourceList || [], ...(wakeSession.source ? { source: wakeSession.source } : {}) } }); }
      if (payload.entity_id === SPOTIFY && service === 'select_source') { const c = states.get(SPOTIFY); states.set(SPOTIFY, { state: c.state === 'idle' ? 'paused' : c.state, attributes: { ...c.attributes, ...(selectAttaches ? { source: payload.source } : {}) } }); }
      if (payload.entity_id === SPOTIFY && service === 'play_media') {
        if (playMediaErr && !alexaWoke) throw Object.assign(new Error('HA returned 400'), { status: playMediaErr });
        if (haPlays) { const c = states.get(SPOTIFY); states.set(SPOTIFY, { state: 'playing', attributes: { ...c.attributes, media_content_id: payload.media_content_id, media_title: 'Track One' } }); }
      }
      if (domain === 'alexa_devices' && echoStarts) { const r = ROOMS.find((x) => `dev-${x.id}` === payload.device_id); if (r) states.set(r.entity, { state: 'playing', attributes: { supported_features: 5644, friendly_name: r.name } }); }
    },
  };
  const webPlayer = {
    playerReady: () => ready,
    async devices() { web.devices += 1; if (listErr) throw listErr; return wakeShows && !woke ? [] : all; },
    async current() {
      if (cur) return typeof cur === 'function' ? cur(last) : cur;
      if (!last) return null;
      const w = last.what;
      const uri = w.offsetUri || (w.uris && w.uris[0]) || TRACK;
      return { playing: true, uri, title: 'x', context: w.contextUri || null, albumUri: null };
    },
    async play(id, what) {
      web.plays.push({ id, what });
      last = { id, what };
      if (playErr && (!playErr.once || web.plays.length === 1)) throw playErr.err;
      const d = devices.find((x) => x.id === id);
      const r = ROOMS.find((x) => CONNECT[x.entity] === (d && d.name));
      states.set(SPOTIFY, { state: 'playing', attributes: { supported_features: ALL, source_list: devices.map((x) => x.name), source: d && d.name, friendly_name: 'Bosley Spotify' } });
      if (onPlay) onPlay({ ha, states, room: r, device: d });
    },
    async transfer(id, startPlaying) { web.transfers.push({ id, startPlaying }); },
  };
  const log = { log: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) };
  const audio = createAudio({ ha, log, retries: 3, retryMs: 1, windowMs: 600, webVerifyMs: 150, textVerifyMs: 250, verifyMs: 60, receiverMs: 120, webPlayer, ...audioOptions });
  const item = (kind, id, extra = {}) => audio.spotify.adopt([{ kind, title: 'x', items: [{ id, type: `spotify://${kind}`, title: 'The Time Life Treasury of Christmas - Volumes 1 and 2 (1987)', sub: '', thumb: '', kind, ...extra }] }])[0].items[0].key;
  return { ha, audio, states, calls, lines, web, item, devices };
}
const play = (t, key, room) => t.audio.handle({ action: 'spotify_play', item: key, room });
const names = (t) => t.calls.map((c) => `${c.domain}.${c.service}`);

test('a listed Connect device: one PUT play with the album as context_uri; no select_source, play_media or Alexa text; confirmed playing before it answers', async () => {
  const t = make();
  const r = await play(t, t.item('album', ALBUM), 'basement');
  assert.deepEqual(r, { ok: true, playing: true });
  assert.equal(t.web.plays.length, 1);
  assert.equal(t.web.plays[0].id, t.devices.find((d) => d.name === CONNECT[BASEMENT.entity]).id, 'the device found by its CONNECT name');
  assert.deepEqual(t.web.plays[0].what, { contextUri: ALBUM });
  assert.deepEqual(names(t), [], 'nothing went through Home Assistant');
  assert.match(t.lines.join('\n'), /step=web_devices ms=\d+ at_ms=\d+ listed=5 found=yes/);
  assert.match(t.lines.join('\n'), /step=web_play ms=\d+ at_ms=\d+ status=ok/);
  assert.match(t.lines.join('\n'), /\[audio\] spotify_play room=basement target=media_player\.study playing_ms=\d+ via=spotify calls=web_play/);
});

test('with no Connect session at all (the entity advertises nothing, the old text-only case) the device list still starts it: playlist context, a track in its context at its offset, a lone track by uri', async () => {
  const t = make({ idleSpotify: true });
  assert.equal((await play(t, t.item('playlist', PLAYLIST), 'basement')).ok, true);
  const inCtx = t.item('track', TRACK, { context: ALBUM });
  assert.equal((await play(t, inCtx, 'basement')).ok, true);
  assert.equal((await play(t, t.item('track', TRACK), 'basement')).ok, true);
  assert.deepEqual(t.web.plays.map((p) => p.what), [{ contextUri: PLAYLIST }, { contextUri: ALBUM, offsetUri: TRACK }, { uris: [TRACK] }]);
  assert.deepEqual(names(t), []);
});

test('a listed but sleeping device (404): transfer without playing first, then play once', async () => {
  const t = make({ playErr: { err: Object.assign(new Error('x'), { status: 404 }), once: true } });
  const r = await play(t, t.item('album', ALBUM), 'basement');
  assert.deepEqual(r, { ok: true, playing: true });
  assert.equal(t.web.transfers.length, 1);
  assert.equal(t.web.transfers[0].startPlaying, false);
  assert.equal(t.web.plays.length, 2);
});

test('Family Room: the receiver is put on CBL/SAT (a source of Game is never ready), then the device list starts it', async () => {
  const t = make({ denon: { state: 'on', source: 'Game' } });
  const r = await play(t, t.item('album', ALBUM), 'family_room');
  assert.deepEqual(r, { ok: true, playing: true });
  const sel = t.calls.filter((c) => c.payload.entity_id === DENON && c.service === 'select_source');
  assert.deepEqual(sel.map((c) => c.payload.source), ['CBL/SAT']);
  assert.equal(t.states.get(DENON).attributes.source, 'CBL/SAT');
  const j = t.lines.join('\n');
  assert.match(j, /receiver=direct receiver_result=ready /);
  assert.match(j, /receiver_input=CBL_SAT/);
  assert.doesNotMatch(j, /already-ready/);
});

test('a Denon that stays on Game is reported as a timeout, never ready or already-ready; one already on CBL/SAT is left alone', async () => {
  const stuck = make({ denon: { state: 'on', source: 'Game' }, denonFollows: false });
  assert.equal((await play(stuck, stuck.item('album', ALBUM), 'family_room')).ok, true);
  const j = stuck.lines.join('\n');
  assert.match(j, /receiver_result=timeout /);
  assert.match(j, /receiver_input=Game/);
  assert.doesNotMatch(j, /receiver_result=(ready|already-ready)/);

  const fine = make({ denon: { state: 'on', source: 'CBL/SAT' } });
  assert.equal((await play(fine, fine.item('album', ALBUM), 'family_room')).ok, true);
  assert.match(fine.lines.join('\n'), /receiver_result=already-ready /);
  assert.equal(fine.calls.filter((c) => c.payload.entity_id === DENON).length, 0);
});

test('a Denon that drifts to Game while the start plays is put back on CBL/SAT once', async () => {
  const t = make({ denon: { state: 'on', source: 'CBL/SAT' }, onPlay: ({ states }) => { const c = states.get(DENON); states.set(DENON, { state: 'on', attributes: { ...c.attributes, source: 'Game' } }); } });
  assert.equal((await play(t, t.item('album', ALBUM), 'family_room')).ok, true);
  assert.deepEqual(t.calls.filter((c) => c.payload.entity_id === DENON).map((c) => c.payload.source), ['CBL/SAT']);
  assert.equal(t.states.get(DENON).attributes.source, 'CBL/SAT');
  assert.match(t.lines.join('\n'), /receiver_recheck=reselected/);
});

const alexa = (t) => t.calls.filter((c) => c.domain === 'alexa_devices').map((c) => c.payload.text_command);
const SPOKEN_ALBUM = 'The Time Life Treasury of Christmas - Volumes 1 and 2 (1987)';
const spokenRoom = (roomId) => spokenTarget({ title: SPOKEN_ALBUM, kind: 'album' }, ROOMS.find((r) => r.id === roomId), null);
const NO_URI = /spotify:/i;

test('device not listed anywhere: the cleaned title is spoken, and the exact album is PUT the moment the Web API lists the device', async () => {
  const t = make({ wakeShows: true });
  const r = await play(t, t.item('album', ALBUM), 'basement');
  assert.deepEqual(r, { ok: true, playing: true });
  assert.deepEqual(alexa(t), [spokenRoom('basement')]);
  assert.doesNotMatch(alexa(t).join(' '), NO_URI);
  assert.equal(t.web.plays.length, 1);
  assert.deepEqual(t.web.plays[0].what, { contextUri: ALBUM });
  const j = t.lines.join('\n');
  assert.match(j, /step=web_devices ms=\d+ at_ms=\d+ listed=0 found=no/);
  assert.match(j, /step=speak_wait ms=\d+ at_ms=\d+ polls=\d+ found=device/);
});

const WEB_PLAYER_ONLY = [{ id: 'webplayer', name: 'Web Player (Chrome)', active: false }];

test('the live case: the Web API lists only Web Player, the entity\'s source_list has the Echo: select_source, wait for the source, play_media with the exact context; no PUT and no Alexa', async () => {
  const t = make({ idleSpotify: false, webList: WEB_PLAYER_ONLY });
  const r = await play(t, t.item('album', ALBUM), 'basement');
  assert.deepEqual(r, { ok: true, playing: true });
  assert.deepEqual(names(t), ['media_player.select_source', 'media_player.play_media']);
  assert.equal(t.calls[0].payload.source, CONNECT[BASEMENT.entity]);
  assert.deepEqual([t.calls[1].payload.media_content_id, t.calls[1].payload.media_content_type], [ALBUM, 'spotify://album']);
  assert.equal(t.web.plays.length, 0);
  assert.deepEqual(alexa(t), []);
  const j = t.lines.join('\n');
  assert.match(j, /step=web_devices ms=\d+ at_ms=\d+ listed=1 found=no names=Web_Player\b/);
  assert.match(j, /step=source_wait ms=\d+ at_ms=\d+ result=set/);
  assert.match(j, /step=verify ms=\d+ at_ms=\d+ result=playing via=spotify/);
});

test('a track inside a playlist on the source path: media_content_id is the track with the playlist as context_uri and the track as the offset', async () => {
  const t = make({ idleSpotify: false, webList: WEB_PLAYER_ONLY });
  assert.equal((await play(t, t.item('track', TRACK, { context: PLAYLIST }), 'basement')).ok, true);
  const pm = t.calls.find((c) => c.service === 'play_media').payload;
  assert.equal(pm.media_content_id, TRACK);
  assert.deepEqual(pm.extra, { context_uri: PLAYLIST, offset: { uri: TRACK } });
});

test('Family Room: the receiver is put on CBL/SAT first (Game is never ready), before the transfer and the play', async () => {
  const t = make({ idleSpotify: false, webList: WEB_PLAYER_ONLY, denon: { state: 'on', source: 'Game' } });
  assert.equal((await play(t, t.item('album', ALBUM), 'family_room')).ok, true);
  assert.deepEqual(t.calls.map((c) => `${c.service}:${c.payload.source || ''}`), ['select_source:CBL/SAT', 'select_source:Family room Echo Dot', 'play_media:']);
  assert.equal(t.states.get(DENON).attributes.source, 'CBL/SAT');
  assert.match(t.lines.join('\n'), /receiver_result=ready /);
});

test('the Family Room receiver is prepared before the wake when the room is not offered anywhere', async () => {
  const t = make({ webList: WEB_PLAYER_ONLY, denon: { state: 'on', source: 'Game' }, audioOptions: { deviceWaitMs: 200 } });
  const r = await play(t, t.item('album', ALBUM), 'family_room');
  assert.equal(r.ok, false);
  const order = t.calls.map((c) => (c.domain === 'alexa_devices' ? `text:${c.payload.text_command}` : `${c.service}:${c.payload.source || ''}`));
  const texts = t.calls.filter((c) => c.domain === 'alexa_devices').map((c) => c.payload.text_command);
  assert.deepEqual(texts, [spokenRoom('family_room'), 'play Spotify on Family room Echo Dot', 'stop']);
  assert.equal(t.calls[0].service, 'select_source');
  assert.equal(t.calls[0].payload.source, 'CBL/SAT');
});

test('the source is not in source_list: the title is spoken, then select_source and play_media once the Echo is offered', async () => {
  const t = make({ idleSpotify: false, webList: WEB_PLAYER_ONLY, sourceList: ['Living Room Echo', 'Web Player (Chrome)'], wakeAdds: CONNECT[BASEMENT.entity] });
  const r = await play(t, t.item('album', ALBUM), 'basement');
  assert.deepEqual(r, { ok: true, playing: true });
  assert.deepEqual(alexa(t), [spokenRoom('basement')]);
  assert.deepEqual(names(t).filter((n) => !n.startsWith('alexa') && !n.endsWith('update_entity')), ['media_player.select_source', 'media_player.play_media']);
  assert.doesNotMatch(alexa(t).join(' '), NO_URI);
  assert.equal(t.web.plays.length, 0);
  assert.match(t.lines.join('\n'), /step=speak_wait ms=\d+ at_ms=\d+ polls=\d+ found=source/);
});

test('never offered after the spoken command or the secondary wake: it fails fast and the Echo is stopped', async () => {
  const t = make({ idleSpotify: false, webList: WEB_PLAYER_ONLY, sourceList: ['Living Room Echo'], audioOptions: { windowMs: 30000, deviceWaitMs: 300 } });
  const t0 = Date.now();
  const r = await play(t, t.item('album', ALBUM), 'basement');
  assert.deepEqual([r.ok, r.status, r.error], [false, 502, 'Not playing']);
  assert.ok(Date.now() - t0 < 2000);
  assert.deepEqual(alexa(t), [spokenRoom('basement'), 'play Spotify on Basement Echo Dot', 'stop']);
  assert.equal(t.web.plays.length, 0);
  assert.equal(t.audio.transferActive(), false);
  assert.match(t.lines.join('\n'), /step=wake_wait [^\n]*found=no/);
});

test('a start that never plays on the source path fails after the verify window with a stop; music already playing the requested item is not stopped', async () => {
  const bad = make({ idleSpotify: false, webList: WEB_PLAYER_ONLY, haPlays: false, audioOptions: { textVerifyMs: 120, verifyMs: 40 } });
  const r = await play(bad, bad.item('album', ALBUM), 'basement');
  assert.deepEqual([r.ok, r.status], [false, 502]);
  assert.deepEqual(alexa(bad), ['stop']);
  const good = make({ idleSpotify: false, webList: WEB_PLAYER_ONLY, haPlays: false, audioOptions: { textVerifyMs: 120, verifyMs: 40, identityMs: 100 } });
  good.states.set(BASEMENT.entity, { state: 'playing', attributes: { supported_features: 5644, friendly_name: BASEMENT.name, media_title: 'The Time Life Treasury of Christmas - Volumes 1 and 2 (1987)' } });
  const g = await play(good, good.item('track', TRACK), 'basement');
  assert.deepEqual(g, { ok: true, playing: true }, 'the Echo was already playing exactly that item');
  assert.deepEqual(alexa(good), [], 'no stop');
  assert.match(good.lines.join('\n'), /rescued=yes/);
});


test('a track inside a playlist is corrected to the exact item after the spoken command: context_uri with the track as the offset; no Spotify URI is spoken', async () => {
  const t = make({ wakeShows: true });
  const key = t.item('track', TRACK, { context: PLAYLIST });
  assert.equal((await play(t, key, 'basement')).ok, true);
  assert.deepEqual(t.web.plays.map((p) => p.what), [{ contextUri: PLAYLIST, offsetUri: TRACK }]);
  assert.deepEqual(alexa(t), [spokenRoom('basement')]);
  assert.doesNotMatch(alexa(t).join(' '), NO_URI);
});

test('a listed device never touches Alexa; the Everywhere start wakes and plays through the same exact path', async () => {
  const t = make();
  assert.equal((await play(t, t.item('album', ALBUM), 'basement')).ok, true);
  assert.deepEqual(alexa(t), []);
  const ev = make({ devices: [{ id: 'devall', name: 'Everywhere', active: false }] });
  const r = await ev.audio.handle({ action: 'spotify_play', item: ev.item('album', ALBUM), room: 'everywhere' });
  assert.equal(r.ok, true);
  assert.deepEqual(ev.web.plays.map((p) => [p.id, p.what]), [['devall', { contextUri: ALBUM }]]);
  assert.deepEqual(alexa(ev), []);
});

// The 3:56 PM ET Nov 25 2026 incident: Spotify was idle with only SELECT_SOURCE, source_list still named Everywhere,
// the Web API listed no devices, select_source never attached, and play_media was rejected with 400. A start now asks
// Alexa to play the item on Spotify everywhere, then plays the exact item once a session exists if needed.
const LIVE_EVERYWHERE_LIST = ['Basement Echo Dot', 'Everywhere', 'Family room Echo Dot', 'Kitchen Echo Show 10', 'Living Room Echo'];

test('Everywhere listed on an idle Spotify entity, source never attaches, play_media is 400: the title is spoken, then the exact item plays once a session exists', async () => {
  const t = make({
    idleSpotify: true,
    webList: [],
    sourceList: LIVE_EVERYWHERE_LIST,
    spotifyAttrs: { supported_features: 2048, source_list: LIVE_EVERYWHERE_LIST },
    selectAttaches: false,
    playMediaErr: 400,
    wakeSession: { source: 'Everywhere' },
    denon: { state: 'on', source: DENON_SOURCE },
    audioOptions: { sourceWaitMs: 40, deviceWaitMs: 400, retryMs: 5, refreshMs: 20, verifyMs: 80, textVerifyMs: 120 },
  });
  const r = await play(t, t.item('playlist', PLAYLIST), 'everywhere');
  assert.deepEqual(r, { ok: true, playing: true });
  assert.deepEqual(alexa(t), [spokenTarget({ title: SPOKEN_ALBUM, kind: 'playlist' }, null, null)]);
  const pm = t.calls.filter((c) => c.service === 'play_media');
  assert.ok(pm.length >= 1, 'the exact playlist is started after the spoken command if a session appears');
  assert.deepEqual([pm[pm.length - 1].payload.media_content_id, pm[pm.length - 1].payload.media_content_type], [PLAYLIST, 'spotify://playlist']);
  const j = t.lines.join('\n');
  assert.match(j, /step=spotify_state [^\n]*chosen=Everywhere/);
  assert.match(j, /step=web_devices [^\n]*listed=0 found=no/);
  assert.match(j, /step=source_wait [^\n]*result=timeout/);
  assert.match(j, /step=source_failed fallback=wake/);
  assert.match(j, /step=speak_wait [^\n]*found=source/);
  assert.match(j, /playing_ms=\d+ via=spotify/);
});

test('a single Echo still starts from a listed idle source when play_media works: no Alexa wake', async () => {
  const t = make({ idleSpotify: false, webList: WEB_PLAYER_ONLY, spotifyState: 'idle', spotifyAttrs: { supported_features: 2048, source_list: LIVE_EVERYWHERE_LIST } });
  assert.equal((await play(t, t.item('album', ALBUM), 'family_room')).ok, true);
  assert.deepEqual(alexa(t), []);
  assert.deepEqual(names(t).slice(-2), ['media_player.select_source', 'media_player.play_media']);
  assert.doesNotMatch(t.lines.join('\n'), /source_failed fallback=wake/);
});

test('the device never appears (no list entry, no source): it fails fast and the Echo is told to stop', async () => {
  const t = make({ devices: [], audioOptions: { windowMs: 30000, deviceWaitMs: 400 } });
  const t0 = Date.now();
  const r = await play(t, t.item('album', ALBUM), 'basement');
  assert.deepEqual([r.ok, r.status, r.error], [false, 502, 'Not playing']);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
  assert.deepEqual(alexa(t), [spokenRoom('basement'), 'play Spotify on Basement Echo Dot', 'stop']);
  assert.equal(t.web.plays.length, 0);
  assert.equal(t.audio.transferActive(), false);
  assert.match(t.lines.join('\n'), /step=wake_wait [^\n]*found=no/);
});

test('the PUT is accepted but currently-playing is another item: no success, the Echo is stopped; a matching item succeeds', async () => {
  const wrong = make({ cur: { playing: true, uri: 'spotify:track:0000000000000000000000', title: 'Teri Meri yaari', context: 'spotify:album:other', albumUri: null }, audioOptions: { identityMs: 200 } });
  const r = await play(wrong, wrong.item('album', ALBUM), 'basement');
  assert.deepEqual([r.ok, r.status, r.error], [false, 502, 'Not playing']);
  assert.deepEqual(alexa(wrong), ['stop']);
  assert.match(wrong.lines.join('\n'), /step=identity [^\n]*result=wrong/);
  const right = make({ cur: { playing: true, uri: TRACK, title: 'x', context: ALBUM, albumUri: ALBUM } });
  assert.equal((await play(right, right.item('album', ALBUM), 'basement')).ok, true);
  assert.deepEqual(alexa(right), []);
  const song = make({ cur: { playing: true, uri: TRACK, title: 'x', context: PLAYLIST, albumUri: ALBUM } });
  assert.equal((await play(song, song.item('track', TRACK, { context: PLAYLIST }), 'basement')).ok, true);
  const lateWrong = make({ cur: (last) => (last ? { playing: true, uri: 'spotify:track:1', title: 'Other', context: null, albumUri: null } : null), audioOptions: { identityMs: 100 } });
  assert.equal((await play(lateWrong, lateWrong.item('track', TRACK), 'basement')).ok, false);
});

test('a sleeping Echo that names a different song through the Echo\'s own media_title is also a failure', async () => {
  const t = make({ cur: () => null, audioOptions: { identityMs: 100 }, onPlay: ({ states, room }) => states.set(room.entity, { state: 'playing', attributes: { supported_features: 5644, media_title: 'Teri Meri yaari' } }) });
  const r = await play(t, t.item('track', TRACK), 'basement');
  assert.equal(r.ok, false);
  assert.deepEqual(alexa(t), ['stop']);
});

test('the device list failing (403, a token from before the playback scopes) cannot start anything: wake, fail fast, stop; with no sign-in at all the entity path is used and no list is read', async () => {
  const t = make({ listErr: Object.assign(new Error('x'), { status: 403 }), audioOptions: { deviceWaitMs: 150 } });
  const r = await play(t, t.item('album', ALBUM), 'basement');
  assert.equal(r.ok, false);
  assert.deepEqual(alexa(t), [spokenRoom('basement'), 'play Spotify on Basement Echo Dot', 'stop']);
  assert.match(t.lines.join('\n'), /step=web_devices ms=\d+ at_ms=\d+ result=error status=403/);
  const off = make({ ready: false, devices: [], audioOptions: { deviceWaitMs: 150 } });
  await play(off, off.item('album', ALBUM), 'basement');
  assert.equal(off.web.devices, 0, 'no sign-in or no scope: the list is never asked for');
  assert.deepEqual(alexa(off), [spokenRoom('basement'), 'play Spotify on Basement Echo Dot', 'stop']);
  assert.doesNotMatch(alexa(off).join(' '), NO_URI);
});

test('a play the API accepts that never shows playing fails fast with Not playing', async () => {
  const t = make();
  t.states.set(SPOTIFY, { state: 'idle', attributes: { supported_features: 0 } });
  const orig = t.web;
  const stuck = make({});
  stuck.states.set(SPOTIFY, { state: 'idle', attributes: { supported_features: 0 } });
  const audio = createAudio({ ha: stuck.ha, log: { log() {}, warn() {}, error() {} }, retries: 3, retryMs: 1, windowMs: 600, webVerifyMs: 120, textVerifyMs: 120, receiverMs: 50, webPlayer: { playerReady: () => true, devices: async () => stuck.devices, play: async () => {}, transfer: async () => {} } });
  const [g] = audio.spotify.adopt([{ kind: 'album', title: 'a', items: [{ id: ALBUM, type: 'spotify://album', title: 'A', sub: '', thumb: '', kind: 'album' }] }]);
  const r = await audio.handle({ action: 'spotify_play', item: g.items[0].key, room: 'basement' });
  assert.deepEqual([r.ok, r.status, r.error], [false, 502, 'Not playing']);
  assert.ok(orig);
});

test('cleanTitle: parentheticals and brackets go, an ampersand reads as and, punctuation goes, long titles end on a whole word', () => {
  assert.equal(cleanTitle('The Time Life Treasury of Christmas - Volumes 1 and 2 (1987)'), 'The Time Life Treasury of Christmas Volumes 1 and 2');
  assert.equal(cleanTitle('Rock & Roll [Remastered] (Deluxe Edition)'), 'Rock and Roll');
  assert.equal(cleanTitle('Don\u2019t Stop: Believin\u2019!'), "Don't Stop Believin'");
  assert.equal(cleanTitle(''), '');
  const long = cleanTitle('A very long album title that keeps going well past the sixty character limit for speech');
  assert.ok(long.length <= 60 && long.endsWith('character') === false && !/\s$/.test(long), long);
  assert.equal(long, 'A very long album title that keeps going well past the');
});

test('end to end against the mock Spotify API: the server lists devices, finds the room by name and sends one PUT play with a bearer token; the client never sees a token or URI', async () => {
  const sp = await startMockSpotify();
  sp.behave.devices = MOCK_DEVICES;
  const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-test-')), 'spotify.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ refresh_token: sp.issueRefresh() }), { mode: 0o600 });
  const st = await startStack({
    mockOptions: { fixtures: withSpotify(withLiveShape(makeStateFixtures()), 'paused') },
    spotifyWeb: { clientId: sp.clientId, redirectUri: 'https://smarthome.tflixapp.com/api/spotify/callback', tokenFile, accountsUrl: sp.accountsUrl, apiUrl: sp.apiUrl },
  });
  try {
    await waitFor(() => st.app.model.has(SPOTIFY));
    const LAN = { Host: '192.168.1.62:5091' };
    sp.behave.onPlay = ({ device }) => st.mock.setState(SPOTIFY, { state: 'playing', attributes: { source: device } });
    const found = (await st.req({ path: `/api/spotify/search?q=${encodeURIComponent('time life')}`, headers: LAN })).json.groups.find((g) => g.kind === 'album').items[0];
    const r = await st.req({ method: 'POST', path: '/api/audio', headers: LAN, body: { action: 'spotify_play', item: found.key, room: 'living_room' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.playing, true);
    assert.equal(st.mock.calls.some((c) => c.domain === 'alexa_devices' || c.service === 'select_source' || c.service === 'play_media'), false);
    const put = sp.calls.find((c) => c.kind === 'play');
    assert.equal(put.contentType, 'application/json');
    assert.equal(put.body.context_uri, `spotify:album:${spotifyId('aThe Time Life Treasury of Christmas - Volumes 1 and 2 (1987)')}`);
    assert.equal(sp.calls.filter((c) => c.kind === 'devices').length, 1);
    assert.doesNotMatch(JSON.stringify(r.json), /spotify:|access-|Bearer/);
    assert.doesNotMatch(st.logs.join('\n'), /access-|refresh-|Bearer/);
    assert.match(st.logs.join('\n'), /step=web_play ms=\d+ at_ms=\d+ status=ok/);
  } finally { await st.close(); await sp.close(); }
});

// What a live Family Room Play All looked like: the tracked Spotify state said nothing useful, the room's source was never found,
// and the fixed wake started a random song that was then stopped.
const LIVE_LIST = ['Basement Echo Dot', 'Family room Echo Dot', 'Kitchen Echo Show 10', 'Living Room Echo', 'Web Player (Chrome)', 'Web Player (Chrome)'];

test('a stale tracked state (idle, no features, no source_list) while Home Assistant already has them: one refresh, then select_source and play_media; Alexa is never spoken to', async () => {
  const t = make({ idleSpotify: true, webList: WEB_PLAYER_ONLY, denon: { state: 'on', source: DENON_SOURCE }, fresh: { state: 'paused', attributes: { supported_features: 444983, source: 'Family room Echo Dot', source_list: LIVE_LIST } } });
  const r = await play(t, t.item('playlist', PLAYLIST), 'family_room');
  assert.deepEqual(r, { ok: true, playing: true });
  assert.deepEqual(alexa(t), [], 'the wake never fires when the entity lists the room\'s source');
  assert.deepEqual(names(t), ['homeassistant.update_entity', 'media_player.select_source', 'media_player.play_media']);
  assert.equal(t.calls[0].payload.entity_id, SPOTIFY);
  assert.equal(t.calls[1].payload.source, 'Family room Echo Dot');
  assert.deepEqual([t.calls[2].payload.media_content_id, t.calls[2].payload.media_content_type], [PLAYLIST, 'spotify://playlist']);
  const j = t.lines.join('\n');
  assert.match(j, /step=spotify_state [^\n]*spotify=idle features=0 select=no play_media=no list=none source=none chosen=none/);
  assert.match(j, /step=spotify_refresh [^\n]*spotify=paused features=444983 select=yes play_media=yes list=6 source=Family_room_Echo_Dot chosen=Family_room_Echo_Dot via=update\+rest/);
  assert.doesNotMatch(j, /step=wake_wait/);
});

test('a listed source with no feature bits at all (idle entity) is still selected and played; no wake', async () => {
  const t = make({ idleSpotify: false, webList: WEB_PLAYER_ONLY, spotifyState: 'idle', spotifyAttrs: { supported_features: 0, source_list: LIVE_LIST } });
  assert.equal((await play(t, t.item('album', ALBUM), 'family_room')).ok, true);
  assert.deepEqual(alexa(t), []);
  assert.deepEqual(names(t).slice(-2), ['media_player.select_source', 'media_player.play_media']);
  assert.match(t.lines.join('\n'), /step=spotify_state [^\n]*spotify=idle features=0 select=no play_media=no list=6 source=none chosen=Family_room_Echo_Dot/);
  assert.doesNotMatch(t.lines.join('\n'), /step=spotify_refresh/);
});

test('every state that is not unavailable counts as alive for the source: paused, off and idle', async () => {
  for (const state of ['paused', 'off', 'idle']) {
    const t = make({ idleSpotify: false, webList: WEB_PLAYER_ONLY, spotifyState: state, spotifyAttrs: { source_list: LIVE_LIST } });
    assert.equal((await play(t, t.item('album', ALBUM), 'basement')).ok, true, state);
    assert.deepEqual(alexa(t), [], state);
  }
});

test('the spoken command started an Echo before Spotify lists it: that is a success when the item can be confirmed or cannot be read, and nothing is stopped', async () => {
  const t = make({ idleSpotify: true, webList: WEB_PLAYER_ONLY, echoStarts: true, audioOptions: { deviceWaitMs: 2000, refreshMs: 20 } });
  const r = await play(t, t.item('album', ALBUM), 'basement');
  assert.deepEqual(r, { ok: true, playing: true });
  assert.deepEqual(alexa(t), [spokenRoom('basement')]);
  const seq = names(t).filter((n) => !n.endsWith('update_entity'));
  assert.deepEqual(seq, ['alexa_devices.send_text_command']);
  const j = t.lines.join('\n');
  assert.match(j, /step=speak_wait [^\n]*found=echo/);
  assert.doesNotMatch(j, /text:stop/);
});

test('the spoken command started an Echo: that is enough when identity is unknown, and the Echo is not stopped', async () => {
  const t = make({ idleSpotify: true, webList: WEB_PLAYER_ONLY, echoStarts: true, fresh: { afterWake: true, attributes: { supported_features: 444983, source_list: LIVE_LIST } }, audioOptions: { deviceWaitMs: 2000, refreshMs: 20 } });
  const r = await play(t, t.item('album', ALBUM), 'basement');
  assert.deepEqual(r, { ok: true, playing: true });
  assert.deepEqual(alexa(t), [spokenRoom('basement')]);
  assert.equal(t.calls.some((c) => c.payload && c.payload.text_command === 'stop'), false);
});

test('after the wake an Echo plays something else and the item never starts: the Echo is stopped', async () => {
  const t = make({ idleSpotify: true, webList: WEB_PLAYER_ONLY, echoStarts: true, haPlays: false, cur: { playing: true, uri: 'spotify:track:random', title: 'Random Song', context: null, albumUri: null }, audioOptions: { deviceWaitMs: 2000, refreshMs: 20, textVerifyMs: 100, identityMs: 100 } });
  const r = await play(t, t.item('track', TRACK), 'basement');
  assert.deepEqual([r.ok, r.status], [false, 502]);
  assert.deepEqual(alexa(t), [spokenRoom('basement'), 'stop']);
});
